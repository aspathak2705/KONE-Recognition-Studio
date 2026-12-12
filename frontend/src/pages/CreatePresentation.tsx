import React, { useState, useRef, useEffect } from "react";
import {
  PhotoMatchingSessionResponse,
  PhotoMatchStatus,
} from "../types/photo_matching";
import { AwardGroup, DynamicGenerationResponse } from "../types/dynamic_presentation";
import { TemplateMimicConfig } from "../types/template_mimic";
import { resolveApiUrl } from "../config/api";

async function parseJsonResponse(res: Response, defaultError: string): Promise<any> {
  const text = await res.text();
  if (!text) {
    throw new Error(`${defaultError} (Status: ${res.status} — Empty response. Ensure backend service is running.)`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${defaultError} (Status: ${res.status}): ${text.slice(0, 150)}`);
  }
}

function formatUserError(err: any, fallback: string): string {
  const msg = err?.message || "";
  if (err instanceof TypeError && /fetch|network/i.test(msg)) {
    return "Cannot connect to backend service. Please verify the KONE Recognition Studio backend is running.";
  }
  return msg || fallback;
}

type WorkflowStep = "upload" | "review_photos" | "review_groups" | "preview";

export function CreatePresentation() {
  const [step, setStep] = useState<WorkflowStep>("upload");
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [photoFiles, setPhotoFiles] = useState<File[]>([]);
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [session, setSession] = useState<PhotoMatchingSessionResponse | null>(null);
  const [awardGroups, setAwardGroups] = useState<AwardGroup[]>([]);
  const [previewResult, setPreviewResult] = useState<DynamicGenerationResponse | null>(null);
  const [generationResult, setGenerationResult] = useState<DynamicGenerationResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"all" | "attention" | "unmatched">("all");

  // Template Mimic Selection
  const [availableTemplates, setAvailableTemplates] = useState<TemplateMimicConfig[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
  const [generationMode, setGenerationMode] = useState<"default" | "template">("default");
  const [isUploadingTemplate, setIsUploadingTemplate] = useState<boolean>(false);
  const [templatesError, setTemplatesError] = useState<string | null>(null);

  const dirInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const excelInputRef = useRef<HTMLInputElement>(null);
  const templateUploadInputRef = useRef<HTMLInputElement>(null);

  const loadAvailableTemplates = async (preferredId?: string) => {
    setTemplatesError(null);
    try {
      const res = await fetch(resolveApiUrl("/api/templates/mimic"));
      if (!res.ok) {
        throw new Error(`Failed to load templates (Status: ${res.status})`);
      }
      const data = await res.json();
      if (Array.isArray(data)) {
        setAvailableTemplates(data);
        if (data.length > 0) {
          const savedId = preferredId || localStorage.getItem("kone_selected_template_id");
          const matched = savedId ? data.find((t: TemplateMimicConfig) => t.template_id === savedId) : undefined;
          const chosenId = matched ? matched.template_id : data[0].template_id;
          setSelectedTemplateId(chosenId);
          localStorage.setItem("kone_selected_template_id", chosenId);
        }
      }
    } catch (err: any) {
      setTemplatesError(formatUserError(err, "Unable to load saved templates."));
    }
  };

  useEffect(() => {
    loadAvailableTemplates();
  }, []);

  const handleInlineTemplateUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || !e.target.files[0]) return;
    const file = e.target.files[0];
    setIsUploadingTemplate(true);
    setTemplatesError(null);
    setErrorMsg(null);
    const formData = new FormData();
    formData.append("file", file);
    try {
      const res = await fetch(resolveApiUrl("/api/templates/mimic/upload"), {
        method: "POST",
        body: formData,
      });
      const data = await parseJsonResponse(res, "Failed to analyze template");
      if (!res.ok) {
        throw new Error(data.detail || "Template upload failed.");
      }
      setGenerationMode("template");
      await loadAvailableTemplates(data.template_id);
    } catch (err: any) {
      setTemplatesError(formatUserError(err, "Failed to upload and analyze template."));
    } finally {
      setIsUploadingTemplate(false);
      if (templateUploadInputRef.current) templateUploadInputRef.current.value = "";
    }
  };

  const handleDirectorySelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const filesArr = Array.from(e.target.files).filter((f) =>
        /\.(jpe?g|png|webp)$/i.test(f.name)
      );
      setPhotoFiles(filesArr);
      setZipFile(null);
    }
  };

  const handleZipSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setZipFile(e.target.files[0]);
      setPhotoFiles([]);
    }
  };

  const handleProcessUpload = async () => {
    if (!excelFile) {
      setErrorMsg("Please select the employee recognition Excel workbook.");
      return;
    }
    if (photoFiles.length === 0 && !zipFile) {
      setErrorMsg("Please select a photo directory or upload a ZIP archive of employee photographs.");
      return;
    }

    setIsProcessing(true);
    setErrorMsg(null);

    const formData = new FormData();
    formData.append("excel_file", excelFile);
    if (zipFile) {
      formData.append("photo_zip", zipFile);
    } else {
      photoFiles.forEach((f) => formData.append("photo_files", f));
    }

    try {
      const res = await fetch(resolveApiUrl("/api/photos/process-dataset"), {
        method: "POST",
        body: formData,
      });
      const data = await parseJsonResponse(res, "Failed to process dataset");
      if (!res.ok) {
        throw new Error(data.detail || "Failed to process dataset.");
      }
      setSession(data);
      setStep("review_photos");
    } catch (err: any) {
      setErrorMsg(formatUserError(err, "Failed to process dataset."));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleResolve = async (
    employeeIndex: number,
    fileId: string | null,
    confirmReuse: boolean = false
  ) => {
    if (!session) return;
    try {
      const res = await fetch(resolveApiUrl(`/api/photos/${session.session_id}/resolve`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employee_record_index: employeeIndex,
          file_id: fileId,
          confirm_reuse: confirmReuse,
        }),
      });

      const data = await parseJsonResponse(res, "Failed to resolve association");
      if (!res.ok) {
        if (data.detail && data.detail.includes("CONFIRMATION_REQUIRED")) {
          const userConfirmed = window.confirm(
            `${data.detail}\n\nDo you want to confirm explicit reuse of this photograph for multiple employees?`
          );
          if (userConfirmed) {
            await handleResolve(employeeIndex, fileId, true);
          }
          return;
        }
        throw new Error(data.detail || "Failed to resolve association.");
      }

      setSession(data);
    } catch (err: any) {
      alert(`Error: ${err.message}`);
    }
  };

  const handleFinalizeAndProceedToGroups = async () => {
    if (!session) return;
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const res = await fetch(resolveApiUrl(`/api/photos/${session.session_id}/finalize`), {
        method: "POST",
      });
      const data = await parseJsonResponse(res, "Cannot finalize dataset");
      if (!res.ok) {
        throw new Error(data.detail || "Cannot finalize dataset.");
      }

      // Group employees by award category locally for review
      const groupsMap: Record<string, { award_name: string; employees: any[] }> = {};
      session.employee_matches.forEach((emp) => {
        const award = (emp.award_name || "Uncategorized").trim();
        if (!groupsMap[award]) {
          groupsMap[award] = { award_name: award, employees: [] };
        }
        groupsMap[award].employees.push(emp);
      });

      const groupsArr: AwardGroup[] = Object.values(groupsMap).map((g) => ({
        award_name: g.award_name,
        normalized_award_name: g.award_name.toLowerCase(),
        employee_count: g.employees.length,
        employees: g.employees,
      }));

      setAwardGroups(groupsArr);
      setStep("review_groups");
    } catch (err: any) {
      setErrorMsg(`Finalization blocked: ${err.message}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePreviewPresentation = async () => {
    if (!session) return;
    if (generationMode === "template" && !selectedTemplateId) {
      setErrorMsg("Please upload or select a Master Template before previewing in Template Mimic Mode.");
      return;
    }
    setIsProcessing(true);
    setErrorMsg(null);
    setGenerationResult(null);
    try {
      const queryParam = generationMode === "template" && selectedTemplateId ? `?template_id=${encodeURIComponent(selectedTemplateId)}` : "";
      const res = await fetch(resolveApiUrl(`/api/photos/${session.session_id}/preview-presentation${queryParam}`), {
        method: "POST",
      });
      const data = await parseJsonResponse(res, "Failed to preview presentation");
      if (!res.ok) {
        throw new Error(data.detail || "Failed to preview presentation.");
      }
      setPreviewResult(data);
      setStep("preview");
    } catch (err: any) {
      setErrorMsg(formatUserError(err, "Failed to generate preview."));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleGeneratePresentation = async () => {
    if (!session) return;
    if (generationMode === "template" && !selectedTemplateId) {
      setErrorMsg("Please upload or select a Master Template before exporting in Template Mimic Mode.");
      return;
    }
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const queryParam = generationMode === "template" && selectedTemplateId ? `?template_id=${encodeURIComponent(selectedTemplateId)}` : "";
      const res = await fetch(resolveApiUrl(`/api/photos/${session.session_id}/generate-presentation${queryParam}`), {
        method: "POST",
      });
      const data = await parseJsonResponse(res, "Failed to export presentation");
      if (!res.ok) {
        throw new Error(data.detail || "Failed to export presentation.");
      }
      setGenerationResult(data);
      setPreviewResult(data);
      setStep("preview");
    } catch (err: any) {
      setErrorMsg(formatUserError(err, "Failed to export presentation."));
    } finally {
      setIsProcessing(false);
    }
  };

  const statusBadge = (status: PhotoMatchStatus, isReused: boolean) => {
    switch (status) {
      case "MATCHED":
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-green-100 text-green-800">
            Matched {isReused ? "(Reused)" : ""}
          </span>
        );
      case "MISSING":
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800">
            Missing
          </span>
        );
      case "AMBIGUOUS":
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-yellow-100 text-yellow-800">
            Ambiguous
          </span>
        );
      case "DUPLICATE_EMPLOYEE_NAME":
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-orange-100 text-orange-800">
            Name Conflict
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-800">
            {status}
          </span>
        );
    }
  };

  const attentionMatches = session
    ? session.employee_matches.filter((m) => m.match_status !== "MATCHED" || !m.assigned_file)
    : [];

  const displayedMatches = session
    ? activeTab === "attention"
      ? attentionMatches
      : session.employee_matches
    : [];

  return (
    <div className="max-w-7xl mx-auto px-4 py-8">
      {/* Header and Stepper */}
      <div className="mb-6 flex flex-col md:flex-row md:items-center md:justify-between border-b pb-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            KONE Recognition Studio — Presentation Generator
          </h1>
          <p className="mt-1 text-sm text-gray-500">
            Select a presentation style or master template, then upload Excel data and employee photographs.
          </p>
        </div>

        {/* Stepper indicator */}
        <div className="mt-4 md:mt-0 flex items-center space-x-2 text-xs font-medium">
          <span className={`px-2 py-1 rounded ${step === "upload" ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-700"}`}>
            1. Upload
          </span>
          <span>→</span>
          <span className={`px-2 py-1 rounded ${step === "review_photos" ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-700"}`}>
            2. Match Photos
          </span>
          <span>→</span>
          <span className={`px-2 py-1 rounded ${step === "review_groups" ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-700"}`}>
            3. Award Groups
          </span>
          <span>→</span>
          <span className={`px-2 py-1 rounded ${step === "preview" ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-700"}`}>
            4. Preview & Download
          </span>
        </div>
      </div>

      {errorMsg && (
        <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-md text-red-700 text-sm">
          {errorMsg}
        </div>
      )}

      {/* STEP 1: SELECT TEMPLATE, THEN UPLOAD EXCEL & PHOTOS */}
      {step === "upload" && (
        <div className="space-y-6">
          {/* 1. Select Presentation Style / Master Template FIRST */}
          <div className="bg-white p-6 rounded-lg shadow border border-gray-200">
            <h3 className="text-sm font-bold text-gray-900 uppercase tracking-wider mb-3">
              1. Select Presentation Visual Style & Master Template
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label
                className={`flex items-start gap-3 p-4 rounded-lg border cursor-pointer transition ${
                  generationMode === "default"
                    ? "border-blue-600 bg-blue-50/50 ring-1 ring-blue-600"
                    : "border-gray-200 hover:bg-gray-50"
                }`}
              >
                <input
                  type="radio"
                  name="step1_generation_mode"
                  value="default"
                  checked={generationMode === "default"}
                  onChange={() => setGenerationMode("default")}
                  className="mt-1 text-blue-600"
                />
                <div>
                  <div className="font-semibold text-gray-900 text-sm">Default Dynamic Layout</div>
                  <div className="text-xs text-gray-500 mt-1">
                    Algorithmically optimized cards, KONE standard corporate blue palette, automatic grid adaptation.
                  </div>
                </div>
              </label>

              <label
                className={`flex items-start gap-3 p-4 rounded-lg border cursor-pointer transition ${
                  generationMode === "template"
                    ? "border-blue-600 bg-blue-50/50 ring-1 ring-blue-600"
                    : "border-gray-200 hover:bg-gray-50"
                }`}
              >
                <input
                  type="radio"
                  name="step1_generation_mode"
                  value="template"
                  checked={generationMode === "template"}
                  onChange={() => setGenerationMode("template")}
                  className="mt-1 text-blue-600"
                />
                <div className="w-full">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-gray-900 text-sm">Template Mimic Mode</span>
                    {availableTemplates.length > 0 ? (
                      <span className="text-[10px] font-bold uppercase tracking-wider bg-purple-100 text-purple-700 px-2 py-0.5 rounded">
                        {availableTemplates.length} Available
                      </span>
                    ) : (
                      <span className="text-[10px] text-amber-600 font-medium">Upload Required</span>
                    )}
                  </div>
                  <div className="text-xs text-gray-500 mt-1">
                    Inherit visual styles, typography, card shapes, and background from an uploaded master template.
                  </div>

                  {templatesError && (
                    <div className="mt-2 p-2 rounded bg-red-50 border border-red-200 text-[11px] text-red-700">
                      {templatesError}
                    </div>
                  )}

                  {generationMode === "template" && (
                    <div className="mt-3 space-y-2">
                      <input
                        type="file"
                        ref={templateUploadInputRef}
                        onChange={handleInlineTemplateUpload}
                        accept=".pptx"
                        className="hidden"
                      />

                      {availableTemplates.length > 0 ? (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <label className="block text-xs font-medium text-gray-700">
                              Select Master Template:
                            </label>
                            <button
                              type="button"
                              disabled={isUploadingTemplate}
                              onClick={(e) => {
                                e.preventDefault();
                                templateUploadInputRef.current?.click();
                              }}
                              className="text-[11px] font-semibold text-blue-600 hover:underline disabled:opacity-50"
                            >
                              {isUploadingTemplate ? "Analyzing..." : "+ Upload New PPTX"}
                            </button>
                          </div>
                          <select
                            value={selectedTemplateId}
                            onChange={(e) => {
                              setSelectedTemplateId(e.target.value);
                              localStorage.setItem("kone_selected_template_id", e.target.value);
                            }}
                            className="w-full text-xs border rounded p-1.5 bg-white text-gray-800"
                          >
                            {availableTemplates.map((t) => (
                              <option key={t.template_id} value={t.template_id}>
                                {t.name} ({t.aspect_ratio}, {t.slide_count} slides)
                              </option>
                            ))}
                          </select>
                        </>
                      ) : (
                        <div className="p-3 rounded border border-dashed border-blue-300 bg-white text-center space-y-2">
                          <p className="text-xs text-gray-600">
                            No saved templates found. Upload a master PowerPoint (.pptx) to analyze and use it right here.
                          </p>
                          <button
                            type="button"
                            disabled={isUploadingTemplate}
                            onClick={(e) => {
                              e.preventDefault();
                              templateUploadInputRef.current?.click();
                            }}
                            className="px-3 py-1.5 rounded bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
                          >
                            {isUploadingTemplate ? "Analyzing Master PPTX..." : "Upload Master PPTX"}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </label>
            </div>
          </div>

          {/* 2 & 3. Excel + Photo Folder Upload */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 bg-white p-6 rounded-lg shadow border border-gray-200">
          <div className="border border-dashed border-gray-300 rounded-lg p-6 text-center hover:border-blue-500 transition-colors">
            <h3 className="text-base font-semibold text-gray-800 mb-2">
              2. Employee Recognition Excel (.xlsx)
            </h3>
            <p className="text-xs text-gray-500 mb-4">
              Supports any Excel column names (e.g., Recipient / Employee Name, Award / Category, Designation, Department, Location).
            </p>
            <input
              type="file"
              ref={excelInputRef}
              accept=".xlsx,.xls"
              className="hidden"
              onChange={(e) => e.target.files && setExcelFile(e.target.files[0])}
            />
            <button
              type="button"
              onClick={() => excelInputRef.current?.click()}
              className="px-4 py-2 bg-blue-600 text-white rounded font-medium text-sm hover:bg-blue-700"
            >
              Select Excel File
            </button>
            {excelFile && (
              <div className="mt-3 text-xs text-green-700 font-medium">
                ✓ {excelFile.name} ({(excelFile.size / 1024).toFixed(1)} KB)
              </div>
            )}
          </div>

          <div className="border border-dashed border-gray-300 rounded-lg p-6 text-center hover:border-blue-500 transition-colors">
            <h3 className="text-base font-semibold text-gray-800 mb-2">
              3. Employee Photographs (Folder or ZIP)
            </h3>
            <p className="text-xs text-gray-500 mb-4">
              Select an entire directory of photos named "Employee Name.jpg/png" or a ZIP folder.
            </p>
            <div className="flex justify-center gap-3">
              <input
                type="file"
                ref={dirInputRef}
                multiple
                // @ts-ignore
                webkitdirectory=""
                // @ts-ignore
                directory=""
                className="hidden"
                onChange={handleDirectorySelect}
              />
              <button
                type="button"
                onClick={() => dirInputRef.current?.click()}
                className="px-4 py-2 bg-gray-800 text-white rounded font-medium text-sm hover:bg-gray-900"
              >
                Select Photo Folder
              </button>

              <input
                type="file"
                ref={zipInputRef}
                accept=".zip"
                className="hidden"
                onChange={handleZipSelect}
              />
              <button
                type="button"
                onClick={() => zipInputRef.current?.click()}
                className="px-4 py-2 bg-gray-200 text-gray-800 rounded font-medium text-sm hover:bg-gray-300"
              >
                Upload ZIP Archive
              </button>
            </div>
            {photoFiles.length > 0 && (
              <div className="mt-3 text-xs text-green-700 font-medium">
                ✓ Selected {photoFiles.length} photo(s) from directory
              </div>
            )}
            {zipFile && (
              <div className="mt-3 text-xs text-green-700 font-medium">
                ✓ Selected ZIP: {zipFile.name} ({(zipFile.size / (1024 * 1024)).toFixed(2)} MB)
              </div>
            )}
          </div>

          <div className="col-span-full pt-4 border-t flex justify-end">
            <button
              onClick={handleProcessUpload}
              disabled={isProcessing || !excelFile || (photoFiles.length === 0 && !zipFile)}
              className="px-6 py-2.5 bg-blue-600 text-white rounded font-semibold text-sm hover:bg-blue-700 disabled:opacity-50"
            >
              {isProcessing ? "Processing & Matching Photos..." : "Match Photos & Review →"}
            </button>
          </div>
          </div>
        </div>
      )}

      {/* STEP 2: REVIEW PHOTOS */}
      {step === "review_photos" && session && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-6 gap-4 bg-white p-4 rounded-lg shadow border border-gray-200 text-center">
            <div className="p-2">
              <div className="text-xl font-bold text-gray-800">{session.total_employees}</div>
              <div className="text-xs text-gray-500 uppercase">Total Employees</div>
            </div>
            <div className="p-2">
              <div className="text-xl font-bold text-green-600">{session.matched_count}</div>
              <div className="text-xs text-gray-500 uppercase">Matched</div>
            </div>
            <div className="p-2">
              <div className="text-xl font-bold text-red-600">{session.missing_count}</div>
              <div className="text-xs text-gray-500 uppercase">Missing</div>
            </div>
            <div className="p-2">
              <div className="text-xl font-bold text-yellow-600">{session.ambiguous_count}</div>
              <div className="text-xs text-gray-500 uppercase">Ambiguous</div>
            </div>
            <div className="p-2">
              <div className="text-xl font-bold text-orange-600">{session.duplicate_name_count}</div>
              <div className="text-xs text-gray-500 uppercase">Name Conflicts</div>
            </div>
            <div className="p-2">
              <div className="text-xl font-bold text-gray-600">{session.unmatched_files_count}</div>
              <div className="text-xs text-gray-500 uppercase">Unmatched Photos</div>
            </div>
          </div>

          <div className="flex justify-between items-center border-b border-gray-200">
            <div className="flex gap-4">
              <button
                onClick={() => setActiveTab("all")}
                className={`py-2 px-3 text-sm font-medium border-b-2 ${
                  activeTab === "all"
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                All Employees ({session.employee_matches.length})
              </button>
              <button
                onClick={() => setActiveTab("attention")}
                className={`py-2 px-3 text-sm font-medium border-b-2 ${
                  activeTab === "attention"
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                Needs Attention ({attentionMatches.length})
              </button>
              <button
                onClick={() => setActiveTab("unmatched")}
                className={`py-2 px-3 text-sm font-medium border-b-2 ${
                  activeTab === "unmatched"
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                Unmatched Files ({session.unmatched_files.length})
              </button>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => setStep("upload")}
                className="px-4 py-2 border rounded text-sm text-gray-700 hover:bg-gray-50"
              >
                ← Back to Upload
              </button>
              <button
                onClick={handleFinalizeAndProceedToGroups}
                disabled={!session.is_dataset_ready || isProcessing}
                className="px-5 py-2 bg-blue-600 text-white rounded font-medium text-sm hover:bg-blue-700 disabled:opacity-40"
              >
                {isProcessing
                  ? "Finalizing..."
                  : session.is_dataset_ready
                  ? "Proceed to Award Groups →"
                  : `Blocked (${attentionMatches.length} issues remaining)`}
              </button>
            </div>
          </div>

          {activeTab === "unmatched" ? (
            <div className="bg-white rounded-lg shadow overflow-hidden border border-gray-200 p-6">
              <h4 className="text-sm font-semibold text-gray-800 mb-4">
                Uploaded Photographs Not Associated With Any Employee
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-4">
                {session.unmatched_files.map((file) => (
                  <div key={file.file_id} className="border rounded p-2 text-center bg-gray-50 flex flex-col items-center">
                    <img
                      src={file.preview_url}
                      alt={file.original_filename}
                      className="w-20 h-20 object-cover rounded mb-2 border"
                    />
                    <div className="text-xs font-medium text-gray-800 truncate w-full" title={file.original_filename}>
                      {file.original_filename}
                    </div>
                  </div>
                ))}
                {session.unmatched_files.length === 0 && (
                  <div className="col-span-full py-8 text-center text-sm text-gray-500">
                    No unmatched photograph files.
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-lg shadow overflow-hidden border border-gray-200">
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-600 uppercase">
                  <tr>
                    <th className="px-4 py-3">Photo</th>
                    <th className="px-4 py-3">Employee Details</th>
                    <th className="px-4 py-3">Award Category</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Associated Photo</th>
                    <th className="px-4 py-3 text-right">Actions / Resolve</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {displayedMatches.map((match) => (
                    <tr key={match.employee_record_index} className={match.is_resolved ? "hover:bg-gray-50" : "bg-red-50/40"}>
                      <td className="px-4 py-3">
                        {match.assigned_file ? (
                          <img
                            src={resolveApiUrl(match.assigned_file.preview_url)}
                            alt={match.employee_name}
                            className="w-12 h-12 object-cover rounded border border-gray-300"
                          />
                        ) : (
                          <div className="w-12 h-12 rounded bg-gray-100 border border-dashed text-xs flex items-center justify-center text-gray-400">
                            No Photo
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-gray-900">{match.employee_name}</div>
                        <div className="text-xs text-gray-500">
                          {match.designation || "—"} {match.branch ? `• ${match.branch}` : ""}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-medium text-gray-700">{match.award_name}</td>
                      <td className="px-4 py-3">
                        {statusBadge(match.match_status, match.is_reused_override)}
                        {match.issue_message && (
                          <div className="text-xs text-red-600 mt-1 max-w-xs">{match.issue_message}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-gray-600">
                        {match.assigned_file ? match.assigned_file.original_filename : "—"}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <select
                          className="text-xs border rounded p-1 bg-white"
                          value={match.assigned_file ? match.assigned_file.file_id : ""}
                          onChange={(e) =>
                            handleResolve(match.employee_record_index, e.target.value ? e.target.value : null)
                          }
                        >
                          <option value="">-- Assign Photo --</option>
                          {session.all_valid_photos.map((p) => (
                            <option key={p.file_id} value={p.file_id}>
                              {p.original_filename}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* STEP 3: REVIEW AWARD GROUPS */}
      {step === "review_groups" && session && (
        <div className="space-y-6">
          <div className="bg-white p-6 rounded-lg shadow border border-gray-200">
            <h3 className="text-lg font-bold text-gray-900 mb-2">Award Category Grouping Summary</h3>
            <p className="text-sm text-gray-500 mb-4">
              All {session.total_employees} employees have been grouped into {awardGroups.length} award categories.
              Dynamic presentation engine will automatically paginate categories and optimize card density.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {awardGroups.map((g) => (
                <div key={g.normalized_award_name} className="border rounded-lg p-4 bg-gray-50">
                  <div className="flex justify-between items-center mb-2">
                    <span className="font-bold text-gray-800 text-sm">{g.award_name}</span>
                    <span className="px-2 py-0.5 rounded text-xs font-semibold bg-blue-100 text-blue-800">
                      {g.employee_count} {g.employee_count === 1 ? "Employee" : "Employees"}
                    </span>
                  </div>
                  <div className="text-xs text-gray-600 line-clamp-2">
                    {g.employees.map((e: any) => e.employee_name).join(", ")}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* GENERATION MODE & TEMPLATE MIMIC SELECTOR */}
          <div className="bg-white p-6 rounded-lg shadow border border-gray-200">
            <h4 className="text-sm font-bold text-gray-900 uppercase tracking-wider mb-3">
              Presentation Visual Style
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label
                className={`flex items-start gap-3 p-4 rounded-lg border cursor-pointer transition ${
                  generationMode === "default"
                    ? "border-blue-600 bg-blue-50/50 ring-1 ring-blue-600"
                    : "border-gray-200 hover:bg-gray-50"
                }`}
              >
                <input
                  type="radio"
                  name="generation_mode"
                  value="default"
                  checked={generationMode === "default"}
                  onChange={() => setGenerationMode("default")}
                  className="mt-1 text-blue-600"
                />
                <div>
                  <div className="font-semibold text-gray-900 text-sm">Default Dynamic Layout</div>
                  <div className="text-xs text-gray-500 mt-1">
                    Algorithmically optimized cards, KONE standard corporate blue palette, automatic grid adaptation.
                  </div>
                </div>
              </label>

              <label
                className={`flex items-start gap-3 p-4 rounded-lg border cursor-pointer transition ${
                  generationMode === "template"
                    ? "border-blue-600 bg-blue-50/50 ring-1 ring-blue-600"
                    : "border-gray-200 hover:bg-gray-50"
                }`}
              >
                <input
                  type="radio"
                  name="generation_mode"
                  value="template"
                  checked={generationMode === "template"}
                  onChange={() => setGenerationMode("template")}
                  className="mt-1 text-blue-600"
                />
                <div className="w-full">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-gray-900 text-sm">Template Mimic Mode</span>
                    {availableTemplates.length > 0 ? (
                      <span className="text-[10px] font-bold uppercase tracking-wider bg-purple-100 text-purple-700 px-2 py-0.5 rounded">
                        {availableTemplates.length} Available
                      </span>
                    ) : (
                      <span className="text-[10px] text-amber-600 font-medium">Upload Required</span>
                    )}
                  </div>
                  <div className="text-xs text-gray-500 mt-1">
                    Inherit visual styles, typography, card shapes, and background from an uploaded master template.
                  </div>

                  {templatesError && (
                    <div className="mt-2 p-2 rounded bg-red-50 border border-red-200 text-[11px] text-red-700">
                      {templatesError}
                    </div>
                  )}

                  {generationMode === "template" && (
                    <div className="mt-3 space-y-2">
                      <input
                        type="file"
                        ref={templateUploadInputRef}
                        onChange={handleInlineTemplateUpload}
                        accept=".pptx"
                        className="hidden"
                      />

                      {availableTemplates.length > 0 ? (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <label className="block text-xs font-medium text-gray-700">
                              Select Master Template:
                            </label>
                            <button
                              type="button"
                              disabled={isUploadingTemplate}
                              onClick={(e) => {
                                e.preventDefault();
                                templateUploadInputRef.current?.click();
                              }}
                              className="text-[11px] font-semibold text-blue-600 hover:underline disabled:opacity-50"
                            >
                              {isUploadingTemplate ? "Analyzing..." : "+ Upload New PPTX"}
                            </button>
                          </div>
                          <select
                            value={selectedTemplateId}
                            onChange={(e) => {
                              setSelectedTemplateId(e.target.value);
                              localStorage.setItem("kone_selected_template_id", e.target.value);
                            }}
                            className="w-full text-xs border rounded p-1.5 bg-white text-gray-800"
                          >
                            {availableTemplates.map((t) => (
                              <option key={t.template_id} value={t.template_id}>
                                {t.name} ({t.aspect_ratio}, {t.slide_count} slides)
                              </option>
                            ))}
                          </select>
                        </>
                      ) : (
                        <div className="p-3 rounded border border-dashed border-blue-300 bg-white text-center space-y-2">
                          <p className="text-xs text-gray-600">
                            No saved templates found. Upload a master PowerPoint (.pptx) to analyze and use it right here.
                          </p>
                          <button
                            type="button"
                            disabled={isUploadingTemplate}
                            onClick={(e) => {
                              e.preventDefault();
                              templateUploadInputRef.current?.click();
                            }}
                            className="px-3 py-1.5 rounded bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
                          >
                            {isUploadingTemplate ? "Analyzing Master PPTX..." : "Upload Master PPTX"}
                          </button>
                        </div>
                      )}

                      {/* Template Layout Summary */}
                      {availableTemplates.find((t) => t.template_id === selectedTemplateId) && (
                        <div className="p-2.5 rounded bg-white border border-gray-200 text-[11px] space-y-1">
                          {(() => {
                            const curTpl = availableTemplates.find((t) => t.template_id === selectedTemplateId)!;
                            return (
                              <>
                                <div className="flex justify-between text-gray-600">
                                  <span>Dimensions: <b>{curTpl.slide_width_in}" × {curTpl.slide_height_in}" ({curTpl.aspect_ratio})</b></span>
                                  <span>Slides: <b>{curTpl.slide_count}</b></span>
                                </div>
                                <div className="text-gray-600 truncate">
                                  Primary Font: <b>{curTpl.theme.primary_font || "Standard"}</b>
                                </div>
                                <div className="flex items-center gap-1 mt-1">
                                  <span className="text-gray-500">Theme Colors:</span>
                                  {curTpl.theme.detected_colors.slice(0, 5).map((col) => (
                                    <span
                                      key={col}
                                      className="inline-block w-3.5 h-3.5 rounded-full border border-gray-300"
                                      style={{ backgroundColor: `#${col}` }}
                                      title={`#${col}`}
                                    />
                                  ))}
                                </div>
                              </>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </label>
            </div>
          </div>

          <div className="flex justify-between">
            <button
              onClick={() => setStep("review_photos")}
              className="px-4 py-2 border rounded text-sm text-gray-700 hover:bg-gray-50"
            >
              ← Back to Photo Review
            </button>
            <div className="flex gap-3">
              <button
                onClick={handlePreviewPresentation}
                disabled={isProcessing}
                className="px-5 py-2.5 bg-blue-600 text-white rounded font-semibold text-sm hover:bg-blue-700 disabled:opacity-50"
              >
                {isProcessing ? "Rendering Preview..." : "Preview Presentation Slides →"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 4: PREVIEW & DOWNLOAD */}
      {step === "preview" && (previewResult || generationResult) && (() => {
        const activeResult = generationResult || previewResult!;
        const isExported = Boolean(generationResult && generationResult.can_download && generationResult.download_url);
        return (
        <div className="space-y-6">
          <div className="bg-white p-6 rounded-lg shadow border border-gray-200 flex flex-col md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex items-center gap-2">
                {isExported ? (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                    ✓ Exported & Ready for Download
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
                    Temporary Preview (Not Saved to History)
                  </span>
                )}
                <span className="text-xs text-gray-500 font-mono">
                  ID: {activeResult.generation_id.slice(0, 8)}...
                </span>
              </div>
              <h2 className="text-xl font-bold text-gray-900 mt-2">
                {isExported ? "Recognition Presentation Ready" : "Populated Presentation Preview"}
              </h2>
              <p className="text-sm text-gray-500 mt-1">
                {activeResult.slide_count} slides across {activeResult.award_categories_count} award categories for {activeResult.total_employees} recognized employees.
              </p>
            </div>

            <div className="mt-4 md:mt-0 flex gap-3">
              <button
                onClick={() => setStep("review_groups")}
                className="px-4 py-2 border rounded text-sm text-gray-700 hover:bg-gray-50"
              >
                Review Groups
              </button>
              {isExported ? (
                <a
                  href={resolveApiUrl(generationResult!.download_url)}
                  download
                  className="px-6 py-2.5 bg-green-600 text-white rounded font-semibold text-sm hover:bg-green-700 inline-flex items-center gap-2"
                >
                  <span>Download Editable PPTX</span>
                </a>
              ) : (
                <button
                  onClick={handleGeneratePresentation}
                  disabled={isProcessing}
                  className="px-6 py-2.5 bg-blue-600 text-white rounded font-semibold text-sm hover:bg-blue-700 disabled:opacity-50"
                >
                  {isProcessing ? "Exporting PPTX..." : "Generate & Export Editable PPTX →"}
                </button>
              )}
            </div>
          </div>

          {/* Rendered Slide Previews */}
          {activeResult.rendered_slide_urls.length > 0 && (
            <div className="bg-white p-6 rounded-lg shadow border border-gray-200">
              <h3 className="text-base font-bold text-gray-900 mb-4">Generated Slide Previews</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {activeResult.rendered_slide_urls.map((url: string, sIdx: number) => (
                  <div key={url} className="border rounded shadow-sm overflow-hidden bg-gray-50">
                    <img src={resolveApiUrl(url)} alt={`Slide ${sIdx + 1}`} className="w-full h-auto object-cover border-b" />
                    <div className="p-2 text-xs font-semibold text-gray-600 text-center">
                      Slide {sIdx + 1}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        );
      })()}
    </div>
  );
}
