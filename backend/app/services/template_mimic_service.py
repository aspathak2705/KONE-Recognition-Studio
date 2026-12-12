import io
import os
import uuid
import datetime
from pathlib import Path
from typing import List, Dict, Tuple, Optional, Set
from collections import Counter
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.dml.color import RGBColor

from app.core.config import settings
from app.services.file_storage import atomic_write_json, read_json_safely
from app.schemas.template_mimic import (
    ElementType,
    RoleCandidate,
    ElementCapability,
    TextStyleInfo,
    VisualElementConfig,
    ContentCluster,
    SlideLayoutConfig,
    TemplateThemePalette,
    TemplateMimicConfig,
)

EMU_PER_INCH = 914400.0


def _emu_to_inch(emu: Optional[int]) -> float:
    if emu is None:
        return 0.0
    return round(float(emu) / EMU_PER_INCH, 3)


def _rgb_to_hex(rgb: Optional[RGBColor]) -> Optional[str]:
    if not rgb:
        return None
    try:
        return f"{rgb[0]:02X}{rgb[1]:02X}{rgb[2]:02X}"
    except Exception:
        return None


class TemplateMimicService:
    @classmethod
    def get_template_storage_dir(cls, template_id: str) -> Path:
        p = settings.STORAGE_DIR / "templates" / template_id
        p.mkdir(parents=True, exist_ok=True)
        return p

    @classmethod
    def analyze_and_register_template(cls, filename: str, content: bytes) -> TemplateMimicConfig:
        """
        Validates, analyzes, and serializes a generic PowerPoint template configuration.
        Does NOT hardcode any employee names, award categories, or domain assumptions.
        """
        if not content:
            raise ValueError("Template content is empty (0 bytes).")

        # Step 1: Open PPTX with python-pptx
        try:
            prs = Presentation(io.BytesIO(content))
        except Exception as e:
            raise ValueError(f"Failed to open presentation: File is corrupted or not a valid PPTX. ({str(e)})")

        template_id = uuid.uuid4().hex
        template_dir = cls.get_template_storage_dir(template_id)
        assets_dir = template_dir / "assets"
        assets_dir.mkdir(parents=True, exist_ok=True)
        raw_pptx_path = template_dir / f"master_{template_id}.pptx"

        # Save raw template binary
        with open(raw_pptx_path, "wb") as f:
            f.write(content)

        slide_width_in = _emu_to_inch(prs.slide_width)
        slide_height_in = _emu_to_inch(prs.slide_height)

        # Determine Aspect Ratio
        ratio_val = slide_width_in / slide_height_in if slide_height_in > 0 else 1.777
        if abs(ratio_val - 16 / 9) < 0.1:
            aspect_ratio = "16:9"
        elif abs(ratio_val - 4 / 3) < 0.1:
            aspect_ratio = "4:3"
        elif abs(ratio_val - 16 / 10) < 0.1:
            aspect_ratio = "16:10"
        else:
            aspect_ratio = f"{round(slide_width_in, 1)}:{round(slide_height_in, 1)}"

        # Analysis State
        all_colors: Counter = Counter()
        all_fonts: Counter = Counter()
        warnings: List[str] = []
        slides_config: List[SlideLayoutConfig] = []

        # Step 2: Analyze Each Slide
        for slide_idx, slide in enumerate(prs.slides):
            elements: List[VisualElementConfig] = []
            shape_idx = 0

            bg_color_rgb, bg_image_path = cls._extract_slide_background(slide, assets_dir, slide_idx)
            if bg_color_rgb:
                all_colors[bg_color_rgb] += 1

            # Extract non-placeholder static shapes from Slide Master and Slide Layout
            # (e.g. corporate logos, header bars, watermarks) so they are preserved behind slide shapes.
            inherited_shapes = []
            try:
                layout = getattr(slide, "slide_layout", None)
                if layout is not None:
                    show_master = slide._element.get("showMasterSp", "1") != "0"
                    layout_show_master = layout._element.get("showMasterSp", "1") != "0"
                    master = getattr(layout, "slide_master", None)
                    if show_master and layout_show_master and master is not None:
                        for m_shape in master.shapes:
                            if not getattr(m_shape, "is_placeholder", False):
                                inherited_shapes.append(m_shape)
                    if show_master:
                        for l_shape in layout.shapes:
                            if not getattr(l_shape, "is_placeholder", False):
                                inherited_shapes.append(l_shape)
            except Exception:
                pass

            for m_shape in inherited_shapes:
                elem = cls._analyze_shape(m_shape, slide_idx, shape_idx, assets_dir=assets_dir)
                if elem:
                    elem.role = RoleCandidate.STATIC
                    elem.capabilities = [ElementCapability.IMMUTABLE]
                    elem.confidence_score = 1.0
                    elements.append(elem)
                    shape_idx += 1

            for shape in slide.shapes:
                elem = cls._analyze_shape(shape, slide_idx, shape_idx, assets_dir=assets_dir)
                if elem:
                    elements.append(elem)
                    shape_idx += 1
                    if elem.unsupported_reason:
                        warnings.append(f"Slide {slide_idx + 1} '{elem.shape_name}': {elem.unsupported_reason}")
                    if elem.text_style and elem.text_style.color_rgb:
                        all_colors[elem.text_style.color_rgb] += 1
                    if elem.text_style and elem.text_style.font_name:
                        all_fonts[elem.text_style.font_name] += 1
                    if elem.fill_color_rgb:
                        all_colors[elem.fill_color_rgb] += 1

            # Detect content clusters (e.g. card regions) via geometric clustering
            clusters = cls._detect_spatial_clusters(elements, slide_width_in, slide_height_in)

            # Heuristics: refine candidate roles based on clustering and geometry
            cls._refine_candidate_roles(elements, clusters, slide_idx, len(prs.slides))

            slide_cfg = SlideLayoutConfig(
                slide_index=slide_idx,
                slide_width_in=slide_width_in,
                slide_height_in=slide_height_in,
                background_color_rgb=bg_color_rgb,
                background_image_path=bg_image_path,
                elements=elements,
                content_clusters=clusters,
                is_suitable_for_content=len(clusters) > 0 or any(e.role in (RoleCandidate.REPLACEABLE_TEXT, RoleCandidate.REPLACEABLE_IMAGE) for e in elements),
                layout_signature=f"s{slide_idx}_c{len(clusters)}_e{len(elements)}",
            )
            slides_config.append(slide_cfg)

        # Step 3: Extract Theme Palette
        detected_colors = [c[0] for c in all_colors.most_common(10)]
        detected_fonts = [f[0] for f in all_fonts.most_common(5)]

        theme = TemplateThemePalette(
            primary_color_rgb=detected_colors[0] if detected_colors else None,
            secondary_color_rgb=detected_colors[1] if len(detected_colors) > 1 else None,
            accent_color_rgb=detected_colors[2] if len(detected_colors) > 2 else None,
            primary_font=detected_fonts[0] if detected_fonts else "Segoe UI",
            secondary_font=detected_fonts[1] if len(detected_fonts) > 1 else None,
            detected_colors=detected_colors,
            detected_fonts=detected_fonts,
        )

        # Step 4: Render Previews via Isolated COM Renderer if Available
        preview_urls = []
        try:
            from app.services.pptx_renderer import PptxRenderer
            renders_dir = template_dir / "renders"
            renders_dir.mkdir(parents=True, exist_ok=True)
            rendered_paths = PptxRenderer.render_presentation_slides(raw_pptx_path, renders_dir, timeout_seconds=30)
            preview_urls = [f"/api/templates/mimic/{template_id}/renders/{p.name}" for p in rendered_paths]
        except Exception:
            # Fallback gracefully if COM worker is unavailable or in sandbox
            preview_urls = []

        now_iso = datetime.datetime.utcnow().isoformat()
        stem_name = Path(filename).stem.replace("_", " ").title()

        config = TemplateMimicConfig(
            template_id=template_id,
            filename=filename,
            name=stem_name,
            version=1,
            created_at=now_iso,
            updated_at=now_iso,
            slide_count=len(prs.slides),
            slide_width_in=slide_width_in,
            slide_height_in=slide_height_in,
            aspect_ratio=aspect_ratio,
            theme=theme,
            slides=slides_config,
            is_valid=True,
            validation_warnings=warnings,
            raw_storage_path=str(raw_pptx_path),
            preview_slide_urls=preview_urls,
        )

        # Step 5: Save config atomically
        config_path = template_dir / "config.json"
        atomic_write_json(config_path, config.model_dump())

        return config

    @classmethod
    def _extract_slide_background(
        cls, slide, assets_dir: Path, slide_idx: int
    ) -> Tuple[Optional[str], Optional[str]]:
        """
        Extracts solid background color or background image from slide, layout, or master.
        """
        bg_color_rgb: Optional[str] = None
        bg_image_path: Optional[str] = None

        # 1. Check solid background fill (slide -> layout -> master)
        sources = [slide]
        if getattr(slide, "follow_master_background", True):
            if hasattr(slide, "slide_layout") and slide.slide_layout is not None:
                sources.append(slide.slide_layout)
                if hasattr(slide.slide_layout, "slide_master") and slide.slide_layout.slide_master is not None:
                    sources.append(slide.slide_layout.slide_master)

        for src in sources:
            try:
                bg = getattr(src, "background", None)
                if bg and bg.fill and bg.fill.type == 1:  # Solid fill
                    hex_c = _rgb_to_hex(getattr(bg.fill.fore_color, "rgb", None))
                    if hex_c:
                        bg_color_rgb = hex_c
                        break
            except Exception:
                pass

        # 2. Check background blip image in XML (slide -> layout -> master)
        r_ns = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed"
        a_ns = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
        p_ns = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
        for src in sources:
            try:
                el = src._element
                bg_pr = el.find(f".//{p_ns}bg/{p_ns}bgPr")
                if bg_pr is not None:
                    blip = bg_pr.find(f".//{a_ns}blipFill/{a_ns}blip")
                    if blip is not None:
                        r_id = blip.get(r_ns)
                        if r_id and r_id in src.part.related_parts:
                            img_part = src.part.related_parts[r_id]
                            ext = getattr(img_part, "ext", None) or "png"
                            out_path = assets_dir / f"bg_s{slide_idx}.{ext}"
                            with open(out_path, "wb") as f:
                                f.write(img_part.blob)
                            bg_image_path = str(out_path)
                            break
            except Exception:
                pass

        return bg_color_rgb, bg_image_path

    @classmethod
    def _analyze_shape(
        cls, shape, slide_idx: int, shape_idx: int, assets_dir: Optional[Path] = None
    ) -> Optional[VisualElementConfig]:
        left = _emu_to_inch(getattr(shape, "left", 0))
        top = _emu_to_inch(getattr(shape, "top", 0))
        width = _emu_to_inch(getattr(shape, "width", 0))
        height = _emu_to_inch(getattr(shape, "height", 0))

        element_id = f"s{slide_idx}_e{shape_idx}_{shape.shape_id if hasattr(shape, 'shape_id') else uuid.uuid4().hex[:6]}"
        shape_name = shape.name or f"Shape_{shape_idx}"
        shape_type_enum = getattr(shape, "shape_type", None)
        rotation = round(float(getattr(shape, "rotation", 0.0) or 0.0), 2)

        element_type = ElementType.UNKNOWN
        capabilities = [ElementCapability.IMMUTABLE]
        text_sample = None
        full_text = None
        text_style = None
        fill_hex = None
        line_hex = None
        line_width_pt = None
        auto_shape_type = None
        is_line = False
        image_asset_path = None
        unsupported_reason = None

        # Inspect Shape Fill
        try:
            if hasattr(shape, "fill") and shape.fill and shape.fill.type == 1:  # Solid fill
                fill_hex = _rgb_to_hex(getattr(shape.fill.fore_color, "rgb", None))
        except Exception:
            pass

        # Inspect Shape Line
        try:
            if hasattr(shape, "line") and shape.line:
                line_hex = _rgb_to_hex(getattr(shape.line.color, "rgb", None))
                if getattr(shape.line, "width", None):
                    line_width_pt = round(float(shape.line.width.pt), 2)
        except Exception:
            pass

        # Inspect AutoShape type
        try:
            if shape_type_enum == MSO_SHAPE_TYPE.AUTO_SHAPE and hasattr(shape, "auto_shape_type"):
                auto_shape_type = shape.auto_shape_type.name
        except Exception:
            pass

        # Check Picture
        if shape_type_enum == MSO_SHAPE_TYPE.PICTURE:
            element_type = ElementType.IMAGE
            capabilities = [ElementCapability.IMAGE_REPLACE, ElementCapability.STYLE_SOURCE]
            if assets_dir is not None:
                try:
                    ext = shape.image.ext or "png"
                    asset_file = assets_dir / f"s{slide_idx}_e{shape_idx}_{getattr(shape, 'shape_id', shape_idx)}.{ext}"
                    with open(asset_file, "wb") as f:
                        f.write(shape.image.blob)
                    image_asset_path = str(asset_file)
                except Exception:
                    # Fallback for vector SVG blips (<asvg:svgBlip r:embed="..."/>) or other embedded rels
                    try:
                        rids = shape._element.xpath('.//*[local-name()="svgBlip"]/@*[local-name()="embed"]')
                        if not rids:
                            rids = shape._element.xpath('.//*[local-name()="blip"]/@*[local-name()="embed"]')
                        if rids and hasattr(shape, "part") and rids[0] in shape.part.rels:
                            target_part = shape.part.rels[rids[0]].target_part
                            partname = str(getattr(target_part, "partname", ""))
                            ext = Path(partname).suffix.lstrip(".") or "svg"
                            asset_file = assets_dir / f"s{slide_idx}_e{shape_idx}_{getattr(shape, 'shape_id', shape_idx)}.{ext}"
                            with open(asset_file, "wb") as f:
                                f.write(target_part.blob)
                            image_asset_path = str(asset_file)
                    except Exception:
                        pass
            # Small heuristic: Is this picture large enough to be an avatar/photo frame or just a tiny icon?
            role = RoleCandidate.REPLACEABLE_IMAGE if (width >= 0.8 and height >= 0.8) else RoleCandidate.STATIC
            return VisualElementConfig(
                element_id=element_id,
                original_shape_id=getattr(shape, "shape_id", None),
                shape_name=shape_name,
                element_type=element_type,
                left_in=left,
                top_in=top,
                width_in=width,
                height_in=height,
                rotation=rotation,
                fill_color_rgb=fill_hex,
                line_color_rgb=line_hex,
                line_width_pt=line_width_pt,
                image_asset_path=image_asset_path,
                role=role,
                capabilities=capabilities,
                confidence_score=0.7 if role == RoleCandidate.REPLACEABLE_IMAGE else 0.4,
            )

        # Check Line / Connector
        if shape_type_enum == MSO_SHAPE_TYPE.LINE:
            is_line = True
            return VisualElementConfig(
                element_id=element_id,
                original_shape_id=getattr(shape, "shape_id", None),
                shape_name=shape_name,
                element_type=ElementType.SHAPE,
                left_in=left,
                top_in=top,
                width_in=width,
                height_in=height,
                rotation=rotation,
                line_color_rgb=line_hex,
                line_width_pt=line_width_pt,
                is_line=True,
                role=RoleCandidate.STATIC,
                capabilities=[ElementCapability.STYLE_SOURCE, ElementCapability.IMMUTABLE],
                confidence_score=0.85,
            )

        # Check Unsupported Complex Shapes (Charts, SmartArt, OLE, Media)
        unsupported_types = {
            getattr(MSO_SHAPE_TYPE, "CHART", None): "Chart",
            getattr(MSO_SHAPE_TYPE, "EMBEDDED_OLE_OBJECT", None): "Embedded OLE Object",
            getattr(MSO_SHAPE_TYPE, "LINKED_OLE_OBJECT", None): "Linked OLE Object",
            getattr(MSO_SHAPE_TYPE, "MEDIA", None): "Media",
            getattr(MSO_SHAPE_TYPE, "IGX_GRAPHIC", None): "SmartArt Graphic",
        }
        if shape_type_enum in unsupported_types and shape_type_enum is not None:
            unsupported_reason = f"{unsupported_types[shape_type_enum]} elements cannot be natively cloned by python-pptx."
            return VisualElementConfig(
                element_id=element_id,
                original_shape_id=getattr(shape, "shape_id", None),
                shape_name=shape_name,
                element_type=ElementType.UNKNOWN,
                left_in=left,
                top_in=top,
                width_in=width,
                height_in=height,
                rotation=rotation,
                role=RoleCandidate.STATIC,
                capabilities=[ElementCapability.IMMUTABLE],
                confidence_score=0.5,
                unsupported_reason=unsupported_reason,
            )

        # Check Text Frame (only if shape has text or is a pure text box / placeholder)
        if hasattr(shape, "has_text_frame") and shape.has_text_frame and shape.text_frame:
            text_val = shape.text_frame.text.strip()
            # If shape is a geometry shape without text (e.g. background/card rectangle), treat as SHAPE container
            if text_val or shape_type_enum in (MSO_SHAPE_TYPE.TEXT_BOX, 14):
                element_type = ElementType.TEXT
                full_text = text_val if text_val else None
                text_sample = text_val[:100] if text_val else None

                # Extract font/style of first paragraph/run
                font_name = None
                font_size_pt = None
                font_bold = None
                font_italic = None
                font_color_hex = None
                alignment = None

                for p in shape.text_frame.paragraphs:
                    if p.alignment:
                        alignment = str(p.alignment)
                    # Check paragraph-level font
                    if p.font:
                        font_name = p.font.name or font_name
                        if p.font.size:
                            font_size_pt = round(float(p.font.size.pt), 1)
                        font_bold = p.font.bold or font_bold
                        font_italic = p.font.italic or font_italic
                        try:
                            font_color_hex = _rgb_to_hex(getattr(p.font.color, "rgb", None)) or font_color_hex
                        except Exception:
                            pass
                    for r in p.runs:
                        if r.font:
                            font_name = r.font.name or font_name
                            if r.font.size:
                                font_size_pt = round(float(r.font.size.pt), 1)
                            font_bold = r.font.bold or font_bold
                            font_italic = r.font.italic or font_italic
                            try:
                                font_color_hex = _rgb_to_hex(getattr(r.font.color, "rgb", None)) or font_color_hex
                            except Exception:
                                pass
                        if font_name or font_size_pt:
                            break
                    if font_name or font_size_pt:
                        break

                text_style = TextStyleInfo(
                    font_name=font_name,
                    font_size_pt=font_size_pt,
                    bold=font_bold,
                    italic=font_italic,
                    color_rgb=font_color_hex,
                    alignment=alignment,
                )

                # Text role heuristic: Is it candidate replaceable text or static title/footer?
                if text_val:
                    role = RoleCandidate.REPLACEABLE_TEXT
                    capabilities = [ElementCapability.TEXT_EDIT, ElementCapability.STYLE_SOURCE]
                    confidence = 0.6
                else:
                    role = RoleCandidate.STATIC
                    confidence = 0.3

                return VisualElementConfig(
                    element_id=element_id,
                    original_shape_id=getattr(shape, "shape_id", None),
                    shape_name=shape_name,
                    element_type=element_type,
                    left_in=left,
                    top_in=top,
                    width_in=width,
                    height_in=height,
                    rotation=rotation,
                    auto_shape_type=auto_shape_type,
                    fill_color_rgb=fill_hex,
                    line_color_rgb=line_hex,
                    line_width_pt=line_width_pt,
                    text_sample=text_sample,
                    full_text=full_text,
                    text_style=text_style,
                    role=role,
                    capabilities=capabilities,
                    confidence_score=confidence,
                )

        # Check Shapes / Rectangles / Containers
        element_type = ElementType.SHAPE
        # If wide and tall container covering area
        is_container = width > 1.5 and height > 1.0
        role = RoleCandidate.CONTAINER if is_container else RoleCandidate.STATIC

        return VisualElementConfig(
            element_id=element_id,
            original_shape_id=getattr(shape, "shape_id", None),
            shape_name=shape_name,
            element_type=element_type,
            left_in=left,
            top_in=top,
            width_in=width,
            height_in=height,
            rotation=rotation,
            auto_shape_type=auto_shape_type,
            fill_color_rgb=fill_hex,
            line_color_rgb=line_hex,
            line_width_pt=line_width_pt,
            role=role,
            capabilities=[ElementCapability.STYLE_SOURCE],
            confidence_score=0.5,
        )

    @classmethod
    def _detect_spatial_clusters(
        cls, elements: List[VisualElementConfig], slide_w: float, slide_h: float
    ) -> List[ContentCluster]:
        """
        Groups visual elements into spatial clusters (e.g. cards) using 2D Euclidean distance.
        """
        # Find potential card containers or clusters of text + images
        clusters: List[ContentCluster] = []
        containers = [e for e in elements if e.role == RoleCandidate.CONTAINER]

        used_ids = set()
        for idx, c in enumerate(containers):
            enclosed_ids = []
            for e in elements:
                if e.element_id == c.element_id:
                    continue
                # Bounding box containment with slight tolerance
                if (
                    e.left_in >= c.left_in - 0.2
                    and e.top_in >= c.top_in - 0.2
                    and (e.left_in + e.width_in) <= (c.left_in + c.width_in + 0.2)
                    and (e.top_in + e.height_in) <= (c.top_in + c.height_in + 0.2)
                ):
                    enclosed_ids.append(e.element_id)
                    used_ids.add(e.element_id)

            if enclosed_ids:
                clusters.append(
                    ContentCluster(
                        cluster_id=f"cluster_{idx}",
                        bounding_box_in=[c.left_in, c.top_in, c.width_in, c.height_in],
                        element_ids=[c.element_id] + enclosed_ids,
                        suggested_role="RECORD_CARD",
                        is_repeating_unit=len(containers) > 1,
                    )
                )

        # Fallback: pair unclustered images with nearest unclustered text label
        # when template cards don't have an enclosing rectangle shape.
        clustered_ids = {eid for cl in clusters for eid in cl.element_ids}
        candidate_images = [
            e
            for e in elements
            if e.element_id not in clustered_ids
            and e.role != RoleCandidate.STATIC
            and e.element_type == ElementType.IMAGE
            and not (e.width_in >= slide_w * 0.85 and e.height_in >= slide_h * 0.85)
            and e.width_in >= 0.5
            and e.height_in >= 0.5
        ]
        candidate_texts = [
            e
            for e in elements
            if e.element_id not in clustered_ids
            and e.role != RoleCandidate.STATIC
            and e.element_type == ElementType.TEXT
            and not (e.top_in < 0.9 and e.width_in > 4.0)
            and not (e.top_in > slide_h - 0.7)
        ]

        if len(candidate_images) >= 2 and candidate_texts:
            paired_pairs: List[tuple[VisualElementConfig, VisualElementConfig]] = []
            used_text_ids = set()
            # Sort images top-to-bottom, left-to-right
            candidate_images.sort(key=lambda im: (round(im.top_in / 1.5), im.left_in))
            for img in candidate_images:
                img_cx = img.left_in + img.width_in / 2.0
                img_bottom = img.top_in + img.height_in
                best_txt = None
                best_dist = float("inf")
                for txt in candidate_texts:
                    if txt.element_id in used_text_ids:
                        continue
                    txt_cx = txt.left_in + txt.width_in / 2.0
                    dx = abs(img_cx - txt_cx)
                    # Text is typically directly below or slightly beside the photo
                    dy = txt.top_in - img_bottom
                    if dx <= 2.2 and -0.6 <= dy <= 2.2:
                        dist = dx + abs(dy)
                        if dist < best_dist:
                            best_dist = dist
                            best_txt = txt
                if best_txt is not None:
                    used_text_ids.add(best_txt.element_id)
                    paired_pairs.append((img, best_txt))

            if len(paired_pairs) >= 2:
                base_idx = len(clusters)
                for offset, (img, txt) in enumerate(paired_pairs):
                    min_l = min(img.left_in, txt.left_in)
                    min_t = min(img.top_in, txt.top_in)
                    max_r = max(img.left_in + img.width_in, txt.left_in + txt.width_in)
                    max_b = max(img.top_in + img.height_in, txt.top_in + txt.height_in)
                    clusters.append(
                        ContentCluster(
                            cluster_id=f"cluster_{base_idx + offset}",
                            bounding_box_in=[min_l, min_t, max_r - min_l, max_b - min_t],
                            element_ids=[img.element_id, txt.element_id],
                            suggested_role="RECORD_CARD",
                            is_repeating_unit=True,
                        )
                    )

        return clusters

    @classmethod
    def _refine_candidate_roles(
        cls,
        elements: List[VisualElementConfig],
        clusters: List[ContentCluster],
        slide_idx: int,
        total_slides: int,
    ):
        """
        Applies non-domain visual heuristics:
        - Top banner text (small height, top < 1.2 in, wide) -> STATIC Header
        - Bottom banner text (top > slide_height - 0.8 in) -> STATIC Footer
        - Elements inside repeating content clusters -> REPLACEABLE
        """
        cluster_elem_ids = set()
        for c in clusters:
            for eid in c.element_ids:
                cluster_elem_ids.add(eid)

        for e in elements:
            if e.element_id in cluster_elem_ids:
                if e.element_type == ElementType.TEXT:
                    e.role = RoleCandidate.REPLACEABLE_TEXT
                    e.confidence_score = 0.85
                elif e.element_type == ElementType.IMAGE:
                    e.role = RoleCandidate.REPLACEABLE_IMAGE
                    e.confidence_score = 0.85
            else:
                # Top header heuristic
                if e.top_in < 1.2 and e.width_in > 4.0 and e.element_type == ElementType.TEXT:
                    e.role = RoleCandidate.STATIC
                    e.confidence_score = 0.9
                # Bottom footer heuristic
                elif e.top_in > 6.5 and e.element_type == ElementType.TEXT:
                    e.role = RoleCandidate.STATIC
                    e.confidence_score = 0.9

    @classmethod
    def load_template_config(cls, template_id: str) -> Optional[TemplateMimicConfig]:
        template_dir = cls.get_template_storage_dir(template_id)
        config_path = template_dir / "config.json"
        data = read_json_safely(config_path)
        if not data:
            return None
        return TemplateMimicConfig(**data)

    @classmethod
    def list_template_configs(cls) -> List[TemplateMimicConfig]:
        base_dir = settings.STORAGE_DIR / "templates"
        if not base_dir.exists():
            return []
        configs = []
        for t_dir in base_dir.iterdir():
            if t_dir.is_dir():
                cfg_file = t_dir / "config.json"
                data = read_json_safely(cfg_file)
                if data:
                    try:
                        configs.append(TemplateMimicConfig(**data))
                    except Exception:
                        pass
        configs.sort(key=lambda x: x.created_at, reverse=True)
        return configs

    @classmethod
    def update_element_role(
        cls,
        template_id: str,
        slide_index: int,
        element_id: str,
        new_role: RoleCandidate,
        user_confirmed: bool = True,
        notes: Optional[str] = None,
    ) -> TemplateMimicConfig:
        config = cls.load_template_config(template_id)
        if not config:
            raise ValueError(f"Template with ID '{template_id}' not found.")

        if slide_index < 0 or slide_index >= len(config.slides):
            raise ValueError(f"Slide index {slide_index} out of range.")

        slide = config.slides[slide_index]
        elem = next((e for e in slide.elements if e.element_id == element_id), None)
        if not elem:
            raise ValueError(f"Element '{element_id}' not found in slide {slide_index}.")

        elem.role = new_role
        elem.user_confirmed = user_confirmed
        if notes:
            elem.notes = notes

        config.updated_at = datetime.datetime.utcnow().isoformat()

        # Save update atomically
        config_path = cls.get_template_storage_dir(template_id) / "config.json"
        atomic_write_json(config_path, config.model_dump())
        return config

    @classmethod
    def configure_slide_layout(
        cls,
        template_id: str,
        slide_index: int,
        layout_role: Optional[str] = None,
        field_mappings: Optional[Dict[str, str]] = None,
    ) -> TemplateMimicConfig:
        config = cls.load_template_config(template_id)
        if not config:
            raise ValueError(f"Template with ID '{template_id}' not found.")

        if slide_index < 0 or slide_index >= len(config.slides):
            raise ValueError(f"Slide index {slide_index} out of range.")

        slide = config.slides[slide_index]
        if layout_role is not None:
            cleaned_role = layout_role.strip().upper()
            if cleaned_role and cleaned_role not in {"COVER", "CONTENT", "CLOSING"}:
                raise ValueError(f"Invalid layout_role '{layout_role}'. Must be COVER, CONTENT, or CLOSING.")
            slide.layout_role = cleaned_role or None

        if field_mappings is not None:
            for k, v in field_mappings.items():
                cleaned_val = v.strip() if isinstance(v, str) else ""
                for cluster in slide.content_clusters:
                    if cleaned_val:
                        cluster.field_mappings[k] = cleaned_val
                    else:
                        cluster.field_mappings.pop(k, None)
                for elem in slide.elements:
                    if elem.element_id == k:
                        elem.target_field = cleaned_val or None

        config.updated_at = datetime.datetime.utcnow().isoformat()
        config_path = cls.get_template_storage_dir(template_id) / "config.json"
        atomic_write_json(config_path, config.model_dump())
        return config
