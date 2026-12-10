import React, { useState, useEffect, useRef } from "react";
import {
  UploadCloud,
  FileCheck,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Palette,
  Type,
  Layout,
  Sliders,
  ChevronRight,
  RefreshCw,
  Image as ImageIcon,
} from "lucide-react";
import {
  TemplateMimicConfig,
  SlideLayoutConfig,
  VisualElementConfig,
  RoleCandidate,
} from "../types/template_mimic";
import { resolveApiUrl } from "../config/api";

const SELECTED_TEMPLATE_STORAGE_KEY = "kone_selected_template_id";

const GENERIC_FIELD_PRESETS = [
  { value: "primary_text", label: "primary_text (Main Title / Name)" },
  { value: "secondary_text", label: "secondary_text (Subtitle / Details)" },
  { value: "total_records", label: "total_records (Cover Count)" },
  { value: "employee_name", label: "employee_name (Session Record)" },
  { value: "award_name", label: "award_name (Group Name)" },
  { value: "designation", label: "designation (Session Record)" },
  { value: "branch", label: "branch (Session Record)" },
  { value: "photo", label: "photo (Image Asset)" },
];

export function TemplateMimicManager() {
  const [templates, setTemplates] = useState<TemplateMimicConfig[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<TemplateMimicConfig | null>(null);
  const [activeSlideIdx, setActiveSlideIdx] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [isSavingConfig, setIsSavingConfig] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [selectedElement, setSelectedElement] = useState<VisualElementConfig | null>(null);
  const [targetFieldInput, setTargetFieldInput] = useState<string>("");
  const [thumbnailError, setThumbnailError] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const syncSelectedTemplate = (tpl: TemplateMimicConfig | null, listOverride?: TemplateMimicConfig[]) => {
    setSelectedTemplate(tpl);
    if (tpl) {
      localStorage.setItem(SELECTED_TEMPLATE_STORAGE_KEY, tpl.template_id);
      if (listOverride) {
        setTemplates(listOverride);
      } else {
        setTemplates((prev) => {
          const exists = prev.some((t) => t.template_id === tpl.template_id);
          return exists ? prev.map((t) => (t.template_id === tpl.template_id ? tpl : t)) : [tpl, ...prev];
        });
      }
    }
  };

  const fetchTemplates = async (preferredId?: string) => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(resolveApiUrl("/api/templates/mimic"));
      if (!res.ok) {
        throw new Error(`Failed to load templates (Status: ${res.status})`);
      }
      const data: TemplateMimicConfig[] = (await res.json()) || [];
      setTemplates(data);

      if (data.length === 0) {
        setSelectedTemplate(null);
        return;
      }

      const savedId = preferredId || selectedTemplate?.template_id || localStorage.getItem(SELECTED_TEMPLATE_STORAGE_KEY);
      const match = savedId ? data.find((t) => t.template_id === savedId) : undefined;
      const chosen = match || data[0];
      setSelectedTemplate(chosen);
      localStorage.setItem(SELECTED_TEMPLATE_STORAGE_KEY, chosen.template_id);
    } catch (err: any) {
      setErrorMsg(err?.message || "Unable to load analyzed templates. Ensure backend service is running.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchTemplates();
  }, []);

  useEffect(() => {
    setTargetFieldInput(selectedElement?.target_field || "");
  }, [selectedElement]);

  useEffect(() => {
    setThumbnailError(false);
  }, [activeSlideIdx, selectedTemplate?.template_id]);

  const handleSelectTemplate = (templateId: string) => {
    const found = templates.find((t) => t.template_id === templateId);
    if (found) {
      setSelectedTemplate(found);
      localStorage.setItem(SELECTED_TEMPLATE_STORAGE_KEY, found.template_id);
      setActiveSlideIdx(0);
      setSelectedElement(null);
      setStatusMsg(null);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || !e.target.files[0]) return;
    const file = e.target.files[0];

    setIsUploading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    const formData = new FormData();
    formData.append("file", file);

    try {
      const res = await fetch(resolveApiUrl("/api/templates/mimic/upload"), {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Upload failed");
      }
      syncSelectedTemplate(data.config);
      setActiveSlideIdx(0);
      setSelectedElement(null);
      setStatusMsg(`Template "${data.config.name}" analyzed and ready.`);
      await fetchTemplates(data.config.template_id);
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to analyze template.");
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleRoleUpdate = async (elemId: string, newRole: RoleCandidate) => {
    if (!selectedTemplate) return;
    setIsSavingConfig(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(resolveApiUrl(`/api/templates/mimic/${selectedTemplate.template_id}/role`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slide_index: activeSlideIdx,
          element_id: elemId,
          role: newRole,
          user_confirmed: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to update element role.");
      }
      syncSelectedTemplate(data);
      const updatedElem = data.slides[activeSlideIdx]?.elements.find(
        (e: VisualElementConfig) => e.element_id === elemId
      );
      setSelectedElement(updatedElem || null);
      setStatusMsg(`Element role updated to ${newRole}.`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to update element role.");
    } finally {
      setIsSavingConfig(false);
    }
  };

  const handleSlideLayoutRoleChange = async (newLayoutRole: string) => {
    if (!selectedTemplate) return;
    setIsSavingConfig(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(resolveApiUrl(`/api/templates/mimic/${selectedTemplate.template_id}/layout`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slide_index: activeSlideIdx,
          layout_role: newLayoutRole,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to update slide layout role.");
      }
      syncSelectedTemplate(data);
      setStatusMsg(newLayoutRole ? `Slide ${activeSlideIdx + 1} assigned as ${newLayoutRole}.` : `Slide ${activeSlideIdx + 1} set to Auto-detect.`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to update slide layout role.");
    } finally {
      setIsSavingConfig(false);
    }
  };

  const handleSaveFieldMapping = async (elemId: string, fieldValue: string) => {
    if (!selectedTemplate) return;
    setIsSavingConfig(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(resolveApiUrl(`/api/templates/mimic/${selectedTemplate.template_id}/layout`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slide_index: activeSlideIdx,
          field_mappings: { [elemId]: fieldValue.trim() },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to save field mapping.");
      }
      syncSelectedTemplate(data);
      const updatedElem = data.slides[activeSlideIdx]?.elements.find(
        (e: VisualElementConfig) => e.element_id === elemId
      );
      setSelectedElement(updatedElem || null);
      setStatusMsg(fieldValue.trim() ? `Mapped element to "${fieldValue.trim()}".` : "Cleared field mapping.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to save field mapping.");
    } finally {
      setIsSavingConfig(false);
    }
  };

  const activeSlide: SlideLayoutConfig | undefined = selectedTemplate?.slides[activeSlideIdx];
  const activeThumbnailUrl = selectedTemplate?.preview_slide_urls?.[activeSlideIdx]
    ? resolveApiUrl(selectedTemplate.preview_slide_urls[activeSlideIdx])
    : null;

  // Detect duplicate explicit layout roles across slides
  const duplicateRoles = (() => {
    if (!selectedTemplate) return [] as string[];
    const counts: Record<string, number> = {};
    selectedTemplate.slides.forEach((s) => {
      if (s.layout_role) {
        counts[s.layout_role] = (counts[s.layout_role] || 0) + 1;
      }
    });
    return Object.entries(counts)
      .filter(([, count]) => count > 1)
      .map(([role]) => role);
  })();

  const getRoleBadge = (role: RoleCandidate) => {
    switch (role) {
      case "STATIC":
        return <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-gray-100 text-gray-700">STATIC</span>;
      case "CONTAINER":
        return <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-blue-100 text-blue-700">CARD CONTAINER</span>;
      case "REPLACEABLE_TEXT":
        return <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800">REPLACEABLE TEXT</span>;
      case "REPLACEABLE_IMAGE":
        return <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-purple-100 text-purple-800">REPLACEABLE PHOTO</span>;
      default:
        return <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800">UNCONFIGURED</span>;
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Header Banner */}
      <div className="rounded-lg border border-border bg-card p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-primary/10 text-primary mb-2">
            <Sparkles className="h-3.5 w-3.5" />
            Generic Template Mimic Engine
          </div>
          <h2 className="text-xl font-bold tracking-tight text-foreground">
            Template Layout & Visual Style Analyzer
          </h2>
          <p className="text-xs text-muted-foreground mt-1 max-w-2xl">
            Upload PowerPoint (.pptx) master templates, switch between saved templates, assign slide roles (COVER, CONTENT, CLOSING), and bind replaceable elements to data fields.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => fetchTemplates()}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-md border text-xs font-medium text-foreground hover:bg-muted/50 cursor-pointer disabled:opacity-50"
            title="Refresh template list"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileUpload}
            accept=".pptx"
            className="hidden"
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-primary text-xs font-semibold text-primary-foreground hover:bg-primary/90 shadow-xs cursor-pointer disabled:opacity-50"
          >
            <UploadCloud className="h-4 w-4" />
            {isUploading ? "Analyzing PPTX..." : "Upload Master PPTX"}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 rounded-md border border-red-200 bg-red-50 text-red-800 text-xs flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="p-3 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 text-xs flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{statusMsg}</span>
        </div>
      )}

      {isLoading && !selectedTemplate ? (
        <div className="rounded-lg border border-border bg-card p-10 text-center text-xs text-muted-foreground">
          <RefreshCw className="h-5 w-5 animate-spin mx-auto mb-2 text-primary" />
          Loading saved templates...
        </div>
      ) : selectedTemplate ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column: Template Selector, Theme Metadata, Slide Layouts */}
          <div className="lg:col-span-3 space-y-4">
            <div className="rounded-lg border border-border bg-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <FileCheck className="h-3.5 w-3.5 text-primary" /> Saved Templates ({templates.length})
                </h3>
              </div>

              {templates.length > 0 && (
                <select
                  aria-label="Select Master Template"
                  value={selectedTemplate.template_id}
                  onChange={(e) => handleSelectTemplate(e.target.value)}
                  className="w-full text-xs border border-border rounded p-2 bg-background text-foreground"
                >
                  {templates.map((t) => (
                    <option key={t.template_id} value={t.template_id}>
                      {t.name} ({t.aspect_ratio}, {t.slide_count} slides)
                    </option>
                  ))}
                </select>
              )}

              <div>
                <p className="text-sm font-bold text-foreground truncate">{selectedTemplate.name}</p>
                <p className="text-[11px] text-muted-foreground truncate">{selectedTemplate.filename}</p>
              </div>

              <div className="pt-2 border-t text-[11px] space-y-1.5 text-muted-foreground">
                <div className="flex justify-between">
                  <span>Aspect Ratio:</span>
                  <span className="font-semibold text-foreground">{selectedTemplate.aspect_ratio}</span>
                </div>
                <div className="flex justify-between">
                  <span>Slide Size:</span>
                  <span className="font-semibold text-foreground">{selectedTemplate.slide_width_in}" × {selectedTemplate.slide_height_in}"</span>
                </div>
                <div className="flex justify-between">
                  <span>Total Slides:</span>
                  <span className="font-semibold text-foreground">{selectedTemplate.slide_count}</span>
                </div>
              </div>
            </div>

            {/* Extracted Theme & Typography */}
            <div className="rounded-lg border border-border bg-card p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                <Palette className="h-3.5 w-3.5 text-primary" /> Brand Theme Colors
              </h3>
              <div className="flex flex-wrap gap-2">
                {selectedTemplate.theme.detected_colors.map((cHex) => (
                  <div key={cHex} className="flex items-center gap-1.5 border rounded px-2 py-1 bg-muted/20">
                    <span className="w-3.5 h-3.5 rounded-full border shadow-2xs" style={{ backgroundColor: `#${cHex}` }} />
                    <span className="text-[10px] font-mono font-medium">#{cHex}</span>
                  </div>
                ))}
              </div>

              <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5 pt-2 border-t">
                <Type className="h-3.5 w-3.5 text-primary" /> Detected Typography
              </h3>
              <div className="space-y-1">
                {selectedTemplate.theme.detected_fonts.map((fName) => (
                  <p key={fName} className="text-xs text-foreground font-medium">
                    • {fName}
                  </p>
                ))}
              </div>
            </div>

            {/* Slide Navigation List */}
            <div className="rounded-lg border border-border bg-card p-4 space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                <Layout className="h-3.5 w-3.5 text-primary" /> Slide Layouts
              </h3>
              {duplicateRoles.length > 0 && (
                <div className="p-2 rounded bg-amber-50 border border-amber-200 text-[10px] text-amber-800">
                  Duplicate slide role(s): {duplicateRoles.join(", ")}. Last assigned slide takes precedence.
                </div>
              )}
              <div className="space-y-1">
                {selectedTemplate.slides.map((s, idx) => (
                  <button
                    key={idx}
                    onClick={() => {
                      setActiveSlideIdx(idx);
                      setSelectedElement(null);
                    }}
                    className={`w-full text-left px-3 py-2 rounded text-xs flex items-center justify-between transition-colors cursor-pointer ${
                      activeSlideIdx === idx
                        ? "bg-primary text-primary-foreground font-semibold"
                        : "hover:bg-muted text-foreground"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 truncate">
                      <span>Slide {idx + 1}</span>
                      {s.layout_role && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                            activeSlideIdx === idx ? "bg-white/20 text-white" : "bg-primary/10 text-primary"
                          }`}
                        >
                          {s.layout_role}
                        </span>
                      )}
                    </div>
                    <ChevronRight className="h-3.5 w-3.5 opacity-60 shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Middle Column: Master Slide Thumbnail, Layout Role & Elements List */}
          <div className="lg:col-span-6 space-y-4">
            {/* Master Template Slide Thumbnail */}
            <div className="rounded-lg border border-border bg-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                <div>
                  <h3 className="text-sm font-bold text-foreground">
                    Master Template Slide {activeSlideIdx + 1} Preview (Unpopulated)
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    Original master slide visual reference — distinct from populated presentation previews.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <label className="text-[11px] font-medium text-muted-foreground">Slide Role:</label>
                  <select
                    aria-label="Slide Layout Role"
                    value={activeSlide?.layout_role || ""}
                    disabled={isSavingConfig}
                    onChange={(e) => handleSlideLayoutRoleChange(e.target.value)}
                    className="text-xs border border-border rounded px-2 py-1 bg-background text-foreground"
                  >
                    <option value="">Auto-detect</option>
                    <option value="COVER">COVER</option>
                    <option value="CONTENT">CONTENT</option>
                    <option value="CLOSING">CLOSING</option>
                  </select>
                </div>
              </div>

              {activeThumbnailUrl && !thumbnailError ? (
                <div className="border rounded overflow-hidden bg-muted/20">
                  <img
                    src={activeThumbnailUrl}
                    alt={`Master Slide ${activeSlideIdx + 1}`}
                    onError={() => setThumbnailError(true)}
                    className="w-full h-auto max-h-64 object-contain mx-auto"
                  />
                </div>
              ) : (
                <div className="border border-dashed rounded p-4 text-center text-xs text-muted-foreground bg-muted/10 flex items-center justify-center gap-2">
                  <ImageIcon className="h-4 w-4 opacity-60" />
                  <span>Master slide thumbnail unavailable (PowerPoint COM render skipped). Inspect slide elements below.</span>
                </div>
              )}
            </div>

            {/* Visual Elements Breakdown */}
            <div className="rounded-lg border border-border bg-card p-5 space-y-4">
              <div className="flex items-center justify-between border-b pb-3">
                <h3 className="text-sm font-bold text-foreground">
                  Slide {activeSlideIdx + 1} Visual Elements Breakdown
                </h3>
                <span className="text-xs text-muted-foreground">
                  {activeSlide?.elements.length || 0} Shapes / Frames ({activeSlide?.content_clusters.length || 0} Clusters)
                </span>
              </div>

              <div className="space-y-2 max-h-[450px] overflow-y-auto pr-1">
                {activeSlide?.elements.map((elem) => {
                  const isSel = selectedElement?.element_id === elem.element_id;
                  return (
                    <div
                      key={elem.element_id}
                      onClick={() => setSelectedElement(elem)}
                      className={`p-3 rounded-md border transition-all cursor-pointer ${
                        isSel
                          ? "border-primary bg-primary/5 shadow-xs"
                          : "border-border hover:border-muted-foreground/30 bg-muted/10"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-xs text-foreground">
                              {elem.shape_name}
                            </span>
                            <span className="text-[10px] text-muted-foreground font-mono">
                              ({elem.element_type})
                            </span>
                            {elem.target_field && (
                              <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-mono">
                                → {elem.target_field}
                              </span>
                            )}
                          </div>

                          {elem.text_sample && (
                            <p className="text-[11px] text-muted-foreground italic line-clamp-1">
                              "{elem.text_sample}"
                            </p>
                          )}

                          <div className="text-[10px] text-muted-foreground flex gap-3">
                            <span>Pos: {elem.left_in}", {elem.top_in}"</span>
                            <span>Size: {elem.width_in}" × {elem.height_in}"</span>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1">
                          {getRoleBadge(elem.role)}
                          {elem.user_confirmed && (
                            <span className="text-[10px] text-emerald-600 flex items-center gap-0.5">
                              <CheckCircle2 className="h-3 w-3" /> Confirmed
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right Column: Element Role Inspector & Field Mapping */}
          <div className="lg:col-span-3 space-y-4">
            <div className="rounded-lg border border-border bg-card p-4 space-y-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                <Sliders className="h-3.5 w-3.5 text-primary" /> Element Inspector
              </h3>

              {selectedElement ? (
                <div className="space-y-4 text-xs">
                  <div>
                    <span className="text-muted-foreground block text-[10px]">Element ID</span>
                    <span className="font-mono text-foreground">{selectedElement.element_id}</span>
                  </div>

                  <div>
                    <span className="text-muted-foreground block text-[10px]">Heuristic Confidence</span>
                    <div className="w-full bg-muted rounded-full h-1.5 mt-1">
                      <div
                        className="bg-primary h-1.5 rounded-full"
                        style={{ width: `${Math.round(selectedElement.confidence_score * 100)}%` }}
                      />
                    </div>
                    <span className="text-[10px] text-muted-foreground mt-0.5 block">
                      {Math.round(selectedElement.confidence_score * 100)}% algorithmic confidence
                    </span>
                  </div>

                  {selectedElement.text_style && (
                    <div className="p-2.5 rounded bg-muted/20 border space-y-1 text-[11px]">
                      <span className="font-semibold block text-foreground">Typography Specs</span>
                      <p>Font: {selectedElement.text_style.font_name || "Inherited"}</p>
                      <p>Size: {selectedElement.text_style.font_size_pt} pt</p>
                      <p>Weight: {selectedElement.text_style.bold ? "Bold" : "Regular"}</p>
                      {selectedElement.text_style.color_rgb && (
                        <p className="flex items-center gap-1">
                          Color: <span className="w-2.5 h-2.5 rounded-full border" style={{ backgroundColor: `#${selectedElement.text_style.color_rgb}` }} />
                          #{selectedElement.text_style.color_rgb}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Manual Role Confirmation Buttons */}
                  <div className="pt-2 border-t space-y-2">
                    <span className="font-bold text-xs text-foreground block">Assign Element Role</span>

                    <button
                      disabled={isSavingConfig}
                      onClick={() => handleRoleUpdate(selectedElement.element_id, "STATIC")}
                      className={`w-full text-left px-3 py-2 rounded text-xs border transition-colors cursor-pointer ${
                        selectedElement.role === "STATIC"
                          ? "bg-gray-100 border-gray-400 font-bold"
                          : "hover:bg-muted"
                      }`}
                    >
                      <span className="font-semibold block">Static Visual</span>
                      <span className="text-[10px] text-muted-foreground block">Logo, branding, immutable header/footer</span>
                    </button>

                    <button
                      disabled={isSavingConfig}
                      onClick={() => handleRoleUpdate(selectedElement.element_id, "CONTAINER")}
                      className={`w-full text-left px-3 py-2 rounded text-xs border transition-colors cursor-pointer ${
                        selectedElement.role === "CONTAINER"
                          ? "bg-blue-50 border-blue-400 text-blue-900 font-bold"
                          : "hover:bg-muted"
                      }`}
                    >
                      <span className="font-semibold block">Card Container</span>
                      <span className="text-[10px] text-muted-foreground block">Background rectangle enclosing card content</span>
                    </button>

                    {selectedElement.element_type === "TEXT" && (
                      <button
                        disabled={isSavingConfig}
                        onClick={() => handleRoleUpdate(selectedElement.element_id, "REPLACEABLE_TEXT")}
                        className={`w-full text-left px-3 py-2 rounded text-xs border transition-colors cursor-pointer ${
                          selectedElement.role === "REPLACEABLE_TEXT"
                            ? "bg-emerald-50 border-emerald-400 text-emerald-900 font-bold"
                            : "hover:bg-muted"
                        }`}
                      >
                        <span className="font-semibold block">Replaceable Text</span>
                        <span className="text-[10px] text-muted-foreground block">Dynamically populated with data</span>
                      </button>
                    )}

                    {selectedElement.element_type === "IMAGE" && (
                      <button
                        disabled={isSavingConfig}
                        onClick={() => handleRoleUpdate(selectedElement.element_id, "REPLACEABLE_IMAGE")}
                        className={`w-full text-left px-3 py-2 rounded text-xs border transition-colors cursor-pointer ${
                          selectedElement.role === "REPLACEABLE_IMAGE"
                            ? "bg-purple-50 border-purple-400 text-purple-900 font-bold"
                            : "hover:bg-muted"
                        }`}
                      >
                        <span className="font-semibold block">Replaceable Photo</span>
                        <span className="text-[10px] text-muted-foreground block">Image frame receiving dynamic photographs</span>
                      </button>
                    )}
                  </div>

                  {/* Element-to-Field Mapping */}
                  {(selectedElement.role === "REPLACEABLE_TEXT" || selectedElement.role === "REPLACEABLE_IMAGE") && (
                    <div className="pt-3 border-t space-y-2">
                      <span className="font-bold text-xs text-foreground block">Field Binding (target_field)</span>
                      <select
                        aria-label="Field Preset"
                        value={GENERIC_FIELD_PRESETS.some((p) => p.value === targetFieldInput) ? targetFieldInput : ""}
                        onChange={(e) => {
                          if (e.target.value) setTargetFieldInput(e.target.value);
                        }}
                        className="w-full text-[11px] border border-border rounded p-1.5 bg-background text-foreground"
                      >
                        <option value="">-- Choose Preset or Type Custom --</option>
                        {GENERIC_FIELD_PRESETS.map((p) => (
                          <option key={p.value} value={p.value}>
                            {p.label}
                          </option>
                        ))}
                      </select>

                      <input
                        type="text"
                        value={targetFieldInput}
                        onChange={(e) => setTargetFieldInput(e.target.value)}
                        placeholder="Custom Excel/data field key"
                        className="w-full text-xs border border-border rounded p-1.5 bg-background text-foreground font-mono"
                      />

                      {!selectedElement.target_field && (
                        <p className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded p-1.5">
                          No explicit field mapped yet. Renderer will use positional fallback unless bound.
                        </p>
                      )}

                      <div className="flex gap-2">
                        <button
                          disabled={isSavingConfig || !targetFieldInput.trim()}
                          onClick={() => handleSaveFieldMapping(selectedElement.element_id, targetFieldInput)}
                          className="flex-1 px-2.5 py-1.5 rounded bg-primary text-primary-foreground text-[11px] font-semibold hover:bg-primary/90 disabled:opacity-50 cursor-pointer"
                        >
                          Save Mapping
                        </button>
                        <button
                          disabled={isSavingConfig || !selectedElement.target_field}
                          onClick={() => {
                            setTargetFieldInput("");
                            handleSaveFieldMapping(selectedElement.element_id, "");
                          }}
                          className="px-2.5 py-1.5 rounded border text-[11px] font-medium hover:bg-muted disabled:opacity-50 cursor-pointer"
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-8 text-center text-xs text-muted-foreground">
                  Select an element from the middle list to inspect its styling, assign its role, and bind a target field.
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-border p-12 text-center space-y-4 bg-card/40">
          <UploadCloud className="h-10 w-10 text-primary mx-auto opacity-70" />
          <div className="space-y-1">
            <h3 className="text-base font-bold text-foreground">No Template Loaded</h3>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              Upload any PowerPoint (.pptx) file to inspect its geometric structure, extracted theme palette, and candidate replaceable elements.
            </p>
          </div>
          <button
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md bg-primary text-xs font-semibold text-primary-foreground hover:bg-primary/90 shadow-xs cursor-pointer"
          >
            <UploadCloud className="h-4 w-4" />
            Upload Master PPTX
          </button>
        </div>
      )}
    </div>
  );
}
