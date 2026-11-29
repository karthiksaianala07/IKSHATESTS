import React, { useState, useRef, useEffect, useCallback } from 'react';
import axios from 'axios';
import { API_URL } from '../config/api';
import { supabase } from '../config/supabase';

/**
 * Universal Image Upload Component with:
 * - Drag & Drop file upload
 * - Clipboard Copy & Paste (Ctrl + V)
 * - Click-to-browse file picker
 * - Visual drag-over highlighting
 * - Preview and quick remove
 */
export default function ImageUploadDropZone({
  imageUrl = '',
  onImageChange,
  variant = 'main', // 'main' | 'option' | 'compact'
  label = 'Main Image Asset (Optional)',
  placeholder = 'Click to upload, drag & drop, or paste (Ctrl+V)',
  className = '',
  disabled = false
}) {
  const [isDragging, setIsDragging] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const containerRef = useRef(null);
  const fileInputRef = useRef(null);

  const uploadFile = useCallback(async (file) => {
    if (!file || !file.type.startsWith('image/')) {
      setUploadError('Please select a valid image file (PNG, JPG, SVG, WebP, etc.)');
      return;
    }

    setIsUploading(true);
    setUploadError(null);

    try {
      let publicUrl = null;

      // 1. Try uploading via backend server with service role
      try {
        const formData = new FormData();
        formData.append('file', file);
        const res = await axios.post(`${API_URL}/api/admin/upload-image`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
          timeout: 20000
        });
        if (res.data?.publicUrl) {
          publicUrl = res.data.publicUrl;
        }
      } catch (backendErr) {
        console.warn('[ImageDropZone] Backend upload failed, attempting Supabase fallback:', backendErr.message);
      }

      // 2. Direct Supabase storage fallback
      if (!publicUrl && supabase) {
        const fileExt = file.name ? file.name.split('.').pop() : 'png';
        const fileName = `${Date.now()}_${Math.random().toString(36).substring(2, 9)}.${fileExt}`;
        const filePath = `questions/${fileName}`;

        const { error: upErr } = await supabase.storage
          .from('question-assets')
          .upload(filePath, file);

        if (upErr) throw upErr;

        const { data } = supabase.storage
          .from('question-assets')
          .getPublicUrl(filePath);

        publicUrl = data?.publicUrl;
      }

      if (!publicUrl) {
        throw new Error('Could not obtain public URL for the uploaded image.');
      }

      onImageChange?.(publicUrl);
    } catch (err) {
      console.error('[ImageDropZone] Upload error:', err);
      setUploadError(err.message || 'Failed to upload image');
    } finally {
      setIsUploading(false);
    }
  }, [onImageChange]);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      uploadFile(file);
    }
    // Reset file input value so re-uploading the same file works
    if (e.target) e.target.value = '';
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled && !isUploading) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (disabled || isUploading) return;

    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      uploadFile(files[0]);
    }
  };

  const handlePaste = useCallback((e) => {
    if (disabled || isUploading) return;

    const clipboardData = e.clipboardData;
    if (!clipboardData) return;

    // Check clipboard files first
    if (clipboardData.files && clipboardData.files.length > 0) {
      const file = clipboardData.files[0];
      if (file.type.startsWith('image/')) {
        e.preventDefault();
        e.stopPropagation();
        uploadFile(file);
        return;
      }
    }

    // Check clipboard items (e.g. from Snipping Tool or screenshot)
    if (clipboardData.items) {
      for (let i = 0; i < clipboardData.items.length; i++) {
        const item = clipboardData.items[i];
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            e.stopPropagation();
            uploadFile(file);
            return;
          }
        }
      }
    }
  }, [disabled, isUploading, uploadFile]);

  // Listen to paste events when mouse is hovered over this dropzone or when it has focus
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onGlobalPaste = (e) => {
      const isFocused = el === document.activeElement || el.contains(document.activeElement);
      if ((isHovered || isFocused) && !disabled && !isUploading) {
        handlePaste(e);
      }
    };

    window.addEventListener('paste', onGlobalPaste);
    return () => window.removeEventListener('paste', onGlobalPaste);
  }, [isHovered, disabled, isUploading, handlePaste]);

  // ─────────────────────────────────────────────────────────────
  // VARIANT: Option Thumbnail / Compact Square (Option A, B, C, D)
  // ─────────────────────────────────────────────────────────────
  if (variant === 'option' || variant === 'compact') {
    return (
      <div
        ref={containerRef}
        tabIndex={0}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onPaste={handlePaste}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        className={`relative group inline-flex items-center gap-1.5 focus:outline-none ${className}`}
        title={imageUrl ? 'Image attached. Click to replace, drop or Ctrl+V to update.' : 'Click to upload, drop image, or press Ctrl+V'}
      >
        <button
          type="button"
          disabled={disabled || isUploading}
          onClick={() => fileInputRef.current?.click()}
          className={`w-10 h-10 shrink-0 flex items-center justify-center rounded-lg border border-dashed transition-all cursor-pointer relative overflow-hidden ${
            isDragging
              ? 'border-cyan-400 bg-cyan-950/60 ring-2 ring-cyan-400/50 shadow-lg scale-105'
              : imageUrl
              ? 'border-emerald-500/70 bg-emerald-950/50 hover:border-emerald-400'
              : 'border-[#034078]/70 hover:border-[#1282a2] bg-[#001f54]/50 hover:bg-[#001f54]/80'
          }`}
        >
          {isUploading ? (
            <span className="material-symbols-outlined text-lg animate-spin text-cyan-400">sync</span>
          ) : imageUrl ? (
            <img src={imageUrl} alt="Option asset" className="w-full h-full object-contain p-0.5" />
          ) : (
            <span className={`material-symbols-outlined text-lg transition-colors ${
              isDragging ? 'text-cyan-300' : 'text-[#fefcfb]/40 group-hover:text-cyan-300'
            }`}>
              {isDragging ? 'download' : 'add_photo_alternate'}
            </span>
          )}
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleFileChange}
          className="hidden"
          disabled={disabled || isUploading}
        />

        {imageUrl && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onImageChange?.(null);
            }}
            className="text-[11px] font-bold text-rose-400 hover:text-rose-300 hover:underline px-1 cursor-pointer"
            title="Remove option image"
          >
            Remove
          </button>
        )}
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────
  // VARIANT: Main Question Image Asset (Full drop zone with preview)
  // ─────────────────────────────────────────────────────────────
  return (
    <div className={`space-y-1.5 ${className}`}>
      {label && (
        <div className="flex items-center justify-between">
          <label className="text-xs font-bold uppercase text-[#fefcfb]/70 tracking-wider">
            {label}
          </label>
          <span className="text-[10px] text-cyan-300/60 font-medium">
            Drag & drop or Paste (<kbd className="px-1 py-0.5 bg-slate-800 rounded text-[9px] border border-slate-700">Ctrl+V</kbd>)
          </span>
        </div>
      )}

      <div
        ref={containerRef}
        tabIndex={0}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onPaste={handlePaste}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        onClick={() => {
          if (!imageUrl && !isUploading) {
            fileInputRef.current?.click();
          }
        }}
        className={`w-full rounded-xl border-2 border-dashed transition-all duration-200 cursor-pointer p-3 flex flex-col items-center justify-center relative select-none focus:outline-none ${
          isDragging
            ? 'border-cyan-400 bg-cyan-950/40 ring-4 ring-cyan-500/20 shadow-xl scale-[1.005]'
            : imageUrl
            ? 'border-emerald-500/40 bg-slate-900/60 cursor-default'
            : isHovered
            ? 'border-[#1282a2] bg-[#034078]/30 shadow-md'
            : 'border-[#034078]/60 bg-[#001f54]/30 hover:border-[#1282a2]'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleFileChange}
          className="hidden"
          disabled={disabled || isUploading}
        />

        {isUploading ? (
          <div className="flex flex-col items-center justify-center py-2 gap-1.5">
            <span className="material-symbols-outlined text-3xl animate-spin text-cyan-400">sync</span>
            <p className="text-xs font-semibold text-cyan-200">Uploading image asset...</p>
          </div>
        ) : imageUrl ? (
          <div className="w-full flex flex-col items-center gap-2">
            <div className="relative group/img max-w-full">
              <img
                src={imageUrl}
                alt="Question Diagram Asset"
                className="max-h-56 w-auto object-contain rounded-lg border border-slate-800 bg-black/40 p-1 shadow-md"
              />
            </div>
            <div className="flex items-center gap-3 mt-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  fileInputRef.current?.click();
                }}
                className="text-xs font-bold text-cyan-300 hover:text-cyan-200 flex items-center gap-1 bg-[#1282a2]/20 hover:bg-[#1282a2]/30 px-2.5 py-1 rounded-md border border-[#1282a2]/40 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-sm">upload</span> Replace
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onImageChange?.(null);
                }}
                className="text-xs font-bold text-rose-400 hover:text-rose-300 flex items-center gap-1 bg-rose-950/30 hover:bg-rose-950/50 px-2.5 py-1 rounded-md border border-rose-900/40 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-sm">close</span> Remove
              </button>
              <span className="text-[11px] text-slate-400">
                (or drag new image / press <kbd className="px-1 py-0.5 bg-slate-800 rounded text-[9px] border border-slate-700">Ctrl+V</kbd> to replace)
              </span>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-2 text-center">
            <span
              className={`material-symbols-outlined text-3xl mb-1.5 transition-transform duration-200 ${
                isDragging ? 'text-cyan-300 scale-125 animate-bounce' : 'text-slate-400 group-hover:text-cyan-300'
              }`}
            >
              {isDragging ? 'file_download' : 'cloud_upload'}
            </span>
            <p className="text-xs font-bold text-slate-200 mb-0.5">
              {isDragging ? 'Release to drop image!' : placeholder}
            </p>
            <p className="text-[11px] text-slate-400">
              Supports PNG, JPG, WebP, SVG • Paste from clipboard (<kbd className="px-1 py-0.5 bg-slate-800 rounded text-[9px] border border-slate-700 text-slate-300">Ctrl+V</kbd>) or drag & drop
            </p>
          </div>
        )}

        {uploadError && (
          <p className="text-xs text-rose-400 mt-2 font-medium bg-rose-950/50 px-2.5 py-1 rounded border border-rose-900/40">
            {uploadError}
          </p>
        )}
      </div>
    </div>
  );
}
