import React from 'react';
import { ShieldCheck, Flame } from 'lucide-react';

interface SynthesisFormatterProps {
  content: string;
}

export function renderFormattedInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|\[\d+\]|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];

    if (token.startsWith('**') && token.endsWith('**')) {
      const inner = token.slice(2, -2);
      parts.push(
        <strong key={match.index} className="font-bold text-white tracking-wide">
          {inner}
        </strong>
      );
    } else if (token.startsWith('[') && token.endsWith(']')) {
      const num = token.slice(1, -1);
      parts.push(
        <span
          key={match.index}
          className="inline-flex items-center justify-center px-1.5 py-0.5 mx-1 text-[11px] font-mono font-bold text-[#F3D97D] bg-[#D4AF37]/15 border border-[#D4AF37]/40 rounded align-baseline shadow-sm"
          title={`Verified Source Citation [${num}]`}
        >
          [{num}]
        </span>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      const inner = token.slice(1, -1);
      parts.push(
        <em key={match.index} className="italic text-[#9CA3AF]">
          {inner}
        </em>
      );
    }

    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
}

export const SynthesisFormatter: React.FC<SynthesisFormatterProps> = ({ content }) => {
  if (!content) return null;

  const lines = content.split(/\r?\n/).map((l) => l.trim());

  const blocks: {
    type: 'header' | 'intro' | 'bullet' | 'footer' | 'paragraph';
    raw: string;
  }[] = [];

  for (const line of lines) {
    if (!line) continue;

    if (line.startsWith('### ') || line.startsWith('## ') || line.startsWith('# ')) {
      blocks.push({ type: 'header', raw: line.replace(/^#+\s*/, '') });
    } else if (
      (line.startsWith('*') && line.endsWith('*') && !line.includes('**')) ||
      line.toLowerCase().includes('extracted directly from verified test ride transcripts') ||
      line.toLowerCase().includes('verified test ride transcripts')
    ) {
      blocks.push({ type: 'footer', raw: line.replace(/^\*|\*$/g, '') });
    } else if (line.startsWith('•') || line.startsWith('-') || line.startsWith('* ')) {
      blocks.push({ type: 'bullet', raw: line.replace(/^[•\-*]\s*/, '') });
    } else if (
      line.toLowerCase().startsWith('based on road tests') ||
      line.toLowerCase().startsWith('top motorcycles evaluated') ||
      line.toLowerCase().startsWith('evaluating top')
    ) {
      blocks.push({ type: 'intro', raw: line });
    } else {
      blocks.push({ type: 'paragraph', raw: line });
    }
  }

  return (
    <div className="space-y-4">
      {blocks.map((block, idx) => {
        if (block.type === 'header') {
          return (
            <div key={idx} className="pb-3 border-b border-[#252A38]">
              <h3 className="text-xl font-bold text-white tracking-tight flex items-center gap-2">
                <Flame className="w-5 h-5 text-[#D4AF37]" />
                <span>{block.raw}</span>
              </h3>
            </div>
          );
        }

        if (block.type === 'intro') {
          return (
            <p key={idx} className="text-sm text-[#A8B0C0] leading-relaxed font-medium">
              {renderFormattedInline(block.raw)}
            </p>
          );
        }

        if (block.type === 'bullet') {
          const itemMatch = block.raw.match(/^\*\*([^*]+)\*\*(?:\s*\[(\d+)\])?(?:\s*:\s*|\s*-\s*)(.*)$/);

          if (itemMatch) {
            const title = itemMatch[1];
            const citation = itemMatch[2];
            const rest = itemMatch[3];

            return (
              <div
                key={idx}
                className="group p-4 rounded-xl bg-[#0D0F15] border border-[#232736] hover:border-[#D4AF37]/45 transition-colors shadow-sm"
              >
                <div className="flex items-start gap-3">
                  <div className="shrink-0 mt-0.5">
                    <span className="w-6 h-6 rounded-md bg-[#D4AF37]/15 border border-[#D4AF37]/35 text-[#F3D97D] flex items-center justify-center font-mono font-bold text-xs">
                      {citation || idx + 1}
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-1.5">
                      <h4 className="text-base font-bold text-white tracking-tight">
                        {title}
                      </h4>
                      {citation && (
                        <span className="text-[10px] font-mono font-semibold uppercase tracking-wider text-[#F3D97D] bg-[#D4AF37]/10 px-2 py-0.5 rounded border border-[#D4AF37]/25">
                          Match #{citation}
                        </span>
                      )}
                    </div>
                    <div className="text-xs sm:text-sm text-[#CBD3E1] leading-relaxed">
                      {renderFormattedInline(rest)}
                    </div>
                  </div>
                </div>
              </div>
            );
          }

          return (
            <div
              key={idx}
              className="p-3.5 rounded-xl bg-[#0D0F15] border border-[#232736] flex items-start gap-3"
            >
              <div className="w-2 h-2 rounded-full bg-[#D4AF37] mt-2 shrink-0" />
              <div className="text-xs sm:text-sm text-[#CBD3E1] leading-relaxed flex-1">
                {renderFormattedInline(block.raw)}
              </div>
            </div>
          );
        }

        if (block.type === 'footer') {
          return (
            <div
              key={idx}
              className="mt-6 pt-4 border-t border-[#232736] flex items-center gap-2 text-xs text-[#9CA3AF]"
            >
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="italic">{block.raw}</span>
            </div>
          );
        }

        return (
          <p key={idx} className="text-sm text-[#D4D8E2] leading-relaxed">
            {renderFormattedInline(block.raw)}
          </p>
        );
      })}
    </div>
  );
};
