import { SafeText } from "@/features/ui/SafeText";
import { richBlocks, type Inline } from "@/features/work/rich-text";
import { isRichHtml } from "@/lib/richtext/detect";
import { sanitizeRichHtml } from "@/lib/richtext/sanitize";
import { stripAppDefaultStyles } from "@/lib/richtext/app-styles";

// D-238: a task description with its formatting and @mentions (rich-text.ts
// turns the text into data; nothing typed becomes HTML). Server and client.
function Parts({ parts }: { parts: Inline[] }) {
  return (
    <>
      {parts.map((part, index) =>
        part.kind === "mention" ? (
          <span key={index} className="rounded bg-primary-50 px-1 font-medium text-primary-700">
            @{part.label}
          </span>
        ) : part.kind === "bold" ? (
          <strong key={index} className="font-semibold">
            {part.children ? <Parts parts={part.children} /> : <SafeText text={part.text} />}
          </strong>
        ) : part.kind === "italic" ? (
          <em key={index}>{part.children ? <Parts parts={part.children} /> : <SafeText text={part.text} />}</em>
        ) : part.kind === "strike" ? (
          <s key={index}>{part.children ? <Parts parts={part.children} /> : <SafeText text={part.text} />}</s>
        ) : part.kind === "underline" ? (
          <u key={index}>{part.children ? <Parts parts={part.children} /> : <SafeText text={part.text} />}</u>
        ) : part.kind === "code" ? (
          <code key={index} className="rounded bg-surface-muted px-1 py-0.5 font-mono text-[0.9em]">
            {part.text}
          </code>
        ) : part.kind === "link" ? (
          <a key={index} href={part.href} target="_blank" rel="noopener noreferrer nofollow" className="link">
            {part.text}
          </a>
        ) : (
          <SafeText key={index} text={part.text} />
        ),
      )}
    </>
  );
}

export function RichText({ text, className = "" }: { text: string; className?: string }) {
  // v1.114.0: a value written with the full editor is HTML; it is sanitised
  // again here (lib/richtext/sanitize.ts: allowlist, rebuilt from a parse
  // tree, every value escaped) before it is shown. Plain values (all older
  // ones) are drawn exactly as before. v1.118.0 (D-691): the app's own font,
  // ink and white background, carried by text copied out of the app, are not
  // drawn (lib/richtext/app-styles.ts), so dark mode shows no white box.
  if (isRichHtml(text)) {
    return <div className={`rt-content rt-view break-words ${className}`} data-testid="rich-text" data-rich="html" dangerouslySetInnerHTML={{ __html: stripAppDefaultStyles(sanitizeRichHtml(text)) }} />;
  }
  return (
    <div className={`break-words ${className}`} data-testid="rich-text">
      {richBlocks(text).map((block, index) =>
        block.kind === "line" ? (
          <p key={index} className="min-h-[1.5em]">
            <Parts parts={block.parts} />
          </p>
        ) : block.kind === "quote" ? (
          <blockquote key={index} className="border-l-4 border-line pl-3 text-ink-muted">
            <Parts parts={block.parts} />
          </blockquote>
        ) : block.kind === "heading" ? (
          <p key={index} className="text-body font-semibold">
            <Parts parts={block.parts} />
          </p>
        ) : block.kind === "bullets" ? (
          <ul key={index} className="list-disc pl-5">
            {block.items.map((item, at) => (
              <li key={at}>
                <Parts parts={item} />
              </li>
            ))}
          </ul>
        ) : (
          <ol key={index} className="list-decimal pl-5">
            {block.items.map((item, at) => (
              <li key={at}>
                <Parts parts={item} />
              </li>
            ))}
          </ol>
        ),
      )}
    </div>
  );
}
