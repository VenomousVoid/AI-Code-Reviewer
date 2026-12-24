import { Check, Copy } from 'lucide-react';
import * as React from 'react';

interface CodeBlockProps {
  code: string;
  label?: string;
}

export function CodeBlock({ code, label = 'shell' }: CodeBlockProps) {
  const [copied, setCopied] = React.useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="docs-codeblock">
      <div className="docs-codeblock-bar">
        <span>{label}</span>
        <button
          type="button"
          className="docs-copy-btn"
          onClick={() => void handleCopy()}
          aria-label={copied ? 'Copied to clipboard' : 'Copy code'}
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}
