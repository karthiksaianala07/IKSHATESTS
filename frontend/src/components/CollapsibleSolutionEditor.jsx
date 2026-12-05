import React, { useState, useEffect } from 'react';
import SmartMathInput from './MathTextEditor';
import ImageUploadDropZone from './ImageUploadDropZone';
import LatexRenderer from './LatexRenderView';

const IMG_MARKDOWN_REGEX = /!\[[^\]]*\]\(([^)]+)\)/;

function parseSolutionValue(raw = '') {
  if (!raw || typeof raw !== 'string') return { textPart: '', imageUrl: '' };
  const match = raw.match(IMG_MARKDOWN_REGEX);
  const imageUrl = match ? match[1] : '';
  const textPart = raw.replace(IMG_MARKDOWN_REGEX, '').trim();
  return { textPart, imageUrl };
}

function serializeSolutionValue(textPart = '', imageUrl = '') {
  const cleanText = (textPart || '').trim();
  const cleanImg = (imageUrl || '').trim();
  if (cleanText && cleanImg) return `${cleanText}\n![Solution](${cleanImg})`;
  if (cleanText) return cleanText;
  if (cleanImg) return `![Solution](${cleanImg})`;
  return '';
}

/**
 * Clean, collapsible Solution / Explanation editor supporting Text, Image, or Both.
 * Initially hidden behind a compact "+ Add Solution (Optional)" button so question forms stay uncluttered.
 */
export default function CollapsibleSolutionEditor({
  value = '',
  onChange,
  placeholder = 'e.g. Using the work-energy theorem: W = \\Delta K = \\frac{1}{2}mv^2...',
  minHeight = '75px'
}) {
  const { textPart, imageUrl } = parseSolutionValue(value);
  const hasContent = Boolean(textPart || imageUrl);

  const [isExpanded, setIsExpanded] = useState(hasContent);
  const [solutionMode, setSolutionMode] = useState(() => {
    if (textPart && imageUrl) return 'both';
    if (imageUrl) return 'image';
    return 'text';
  });

  // Collapse automatically when parent resets value to empty after saving
  useEffect(() => {
    if (!value) {
      setIsExpanded(false);
    } else {
      setIsExpanded(true);
      const parsed = parseSolutionValue(value);
      if (parsed.textPart && parsed.imageUrl) setSolutionMode('both');
      else if (parsed.imageUrl && !parsed.textPart) setSolutionMode('image');
    }
  }, [value]);

  const handleModeChange = (nextMode) => {
    setSolutionMode(nextMode);
    if (nextMode === 'text' && imageUrl) {
      onChange?.(serializeSolutionValue(textPart, ''));
    } else if (nextMode === 'image' && textPart) {
      onChange?.(serializeSolutionValue('', imageUrl));
    }
  };

  if (!isExpanded && !hasContent) {
    return (
      <div className="pt-1">
        <button
          type="button"
          onClick={() => setIsExpanded(true)}
          className="px-3.5 py-2 rounded-xl border border-dashed border-emerald-500/40 bg-emerald-950/20 hover:bg-emerald-950/40 text-emerald-300 text-xs font-bold inline-flex items-center gap-2 transition-all cursor-pointer"
        >
          <span className="material-symbols-outlined text-base">add_circle</span>
          <span>Add Solution (Optional)</span>
        </button>
      </div>
    );
  }

  return (
    <div className="p-4 rounded-xl bg-slate-950/60 border border-emerald-500/25 space-y-3 animate-in fade-in duration-200">
      {/* Header & Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase text-emerald-300 tracking-wider flex items-center gap-1.5">
          <span className="material-symbols-outlined text-base">lightbulb</span>
          Solution / Explanation (Optional)
        </span>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex bg-slate-900 p-0.5 rounded-lg border border-slate-800">
            {[
              { id: 'text', label: 'Text', icon: 'notes' },
              { id: 'image', label: 'Image', icon: 'image' },
              { id: 'both', label: 'Text + Image', icon: 'perm_media' }
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => handleModeChange(m.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold inline-flex items-center gap-1 transition-all cursor-pointer border-none ${
                  solutionMode === m.id
                    ? 'bg-emerald-600/30 text-emerald-200 shadow-sm'
                    : 'bg-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="material-symbols-outlined text-[13px]">{m.icon}</span>
                <span>{m.label}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              if (hasContent) {
                onChange?.('');
              }
              setIsExpanded(false);
            }}
            className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-slate-400 hover:text-rose-300 hover:bg-rose-950/30 border border-slate-800 cursor-pointer bg-transparent inline-flex items-center gap-1"
            title={hasContent ? 'Clear and hide solution' : 'Hide solution section'}
          >
            <span className="material-symbols-outlined text-[13px]">close</span>
            <span>{hasContent ? 'Remove' : 'Hide'}</span>
          </button>
        </div>
      </div>

      {/* Text Editor */}
      {(solutionMode === 'text' || solutionMode === 'both') && (
        <SmartMathInput
          mode="rich"
          label=""
          placeholder={placeholder}
          value={textPart}
          onChange={(val) => onChange?.(serializeSolutionValue(val, solutionMode === 'both' ? imageUrl : ''))}
          minHeight={minHeight}
        />
      )}

      {/* Image DropZone */}
      {(solutionMode === 'image' || solutionMode === 'both') && (
        <ImageUploadDropZone
          variant="main"
          label="Solution Image / Handwritten Diagram (Optional)"
          placeholder="Click to upload, drag & drop, or Ctrl+V solution image"
          imageUrl={imageUrl}
          onImageChange={(url) => onChange?.(serializeSolutionValue(solutionMode === 'both' ? textPart : '', url || ''))}
        />
      )}

      {/* Live Preview */}
      {hasContent && (
        <div className="p-3 bg-emerald-950/20 rounded-lg border border-emerald-500/30">
          <p className="text-[10px] uppercase font-bold text-emerald-400 mb-1 flex items-center gap-1 font-mono">
            <span className="material-symbols-outlined text-xs">check_circle</span>
            Live Solution Preview:
          </p>
          <div className="text-xs text-slate-200 leading-relaxed">
            <LatexRenderer text={value} />
          </div>
        </div>
      )}
    </div>
  );
}
