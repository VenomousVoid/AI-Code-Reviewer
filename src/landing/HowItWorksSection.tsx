import { Check, X } from 'lucide-react';
import * as React from 'react';

interface WorkflowStep {
  title: string;
  body: string;
}

const WORKFLOW_STEPS: WorkflowStep[] = [
  {
    title: 'A pull request opens',
    body: 'GitHub sends a signed webhook and a review is queued. Drafts are skipped.',
  },
  {
    title: 'It reads the change',
    body: 'It fetches the diff and source files and works out which functions changed.',
  },
  {
    title: 'It looks around the change',
    body: 'Static analysis follows imports, callers and related tests, within size limits.',
  },
  {
    title: 'Gemini reviews it',
    body: 'Only the selected snippets are sent, using your key.',
  },
  {
    title: 'Every finding is checked',
    body: 'Findings that fail the checks never reach your pull request.',
  },
  {
    title: 'You get a comment',
    body: 'One review on your changed lines. You decide what to do.',
  },
];

const CHECKLIST_ITEMS = [
  { label: 'line is in the diff', pass: true },
  { label: 'evidence found', pass: true },
  { label: 'duplicate', pass: false },
  { label: 'low confidence', pass: false },
] as const;

interface WorkflowStageProps {
  step: number;
  isStatic?: boolean;
}

function WorkflowStage({ step, isStatic = false }: WorkflowStageProps) {
  const showStatus = step === 0;
  const isDiff = step >= 1;
  const showMap = step >= 2 && step <= 4;
  const showNodes = step >= 2 && step <= 4;
  const showGemini = step === 3;
  const showDots = step === 3 && !isStatic;
  const showChecklist = step === 4;
  const showComment = step >= 5;

  return (
    <div
      className={`wf-stage ${isStatic ? 'wf-stage-static' : ''}`}
      aria-label={`Step ${step + 1}: ${WORKFLOW_STEPS[step]?.title ?? ''}`}
    >
      {/* Single code window for src/tasks/save.ts */}
      <div className="wf-window">
        <div className="wf-window-bar">
          <span className="wf-filename">src/tasks/save.ts</span>
        </div>

        {/* Step 1 status line */}
        <div
          className={`wf-status-wrap ${showStatus ? 'wf-open' : ''}`}
          aria-hidden={!showStatus}
        >
          <div className="wf-status-inner">
            <span className="wf-status-dot" aria-hidden="true" />
            <span>signature verified, review queued</span>
          </div>
        </div>

        {/* Code lines */}
        <div className="wf-code" role="region" aria-label="save.ts code preview">
          <div className="wf-line">
            <span className="wf-ln">1</span>
            <span className="wf-tok">
              <span className="wf-kw">export async function</span> saveTask(task: Task) {'{'}
            </span>
          </div>

          <div className="wf-line">
            <span className="wf-ln">2</span>
            <span className="wf-tok">  validateTask(task);</span>
          </div>

          <div className={`wf-line wf-line-old ${isDiff ? 'is-removed' : ''}`}>
            <span className="wf-ln">{isDiff ? '−' : '3'}</span>
            <span className="wf-tok">  await db.tasks.save(task);</span>
          </div>

          <div
            className={`wf-line-new-wrap ${isDiff ? 'wf-open' : ''}`}
            aria-hidden={!isDiff}
          >
            <div className="wf-line wf-line-new">
              <span className="wf-ln">+</span>
              <span className="wf-tok">  db.tasks.save(task);</span>
            </div>
          </div>

          {/* Step 6 inline review comment directly under the changed line */}
          <div
            className={`wf-comment-wrap ${showComment ? 'wf-open' : ''}`}
            aria-hidden={!showComment}
          >
            <div className="wf-comment-inner">
              <div className="wf-comment">
                <span className="wf-comment-sev">High.</span>{' '}
                <span>Save is no longer awaited.</span>
              </div>
            </div>
          </div>

          <div className="wf-line">
            <span className="wf-ln">4</span>
            <span className="wf-tok">  <span className="wf-kw">return</span> task.id;</span>
          </div>

          <div className="wf-line">
            <span className="wf-ln">5</span>
            <span className="wf-tok">{'}'}</span>
          </div>
        </div>
      </div>

      {/* SVG context map & checklist below the code window (folds away in step 6) */}
      <div
        className={`wf-map-wrap ${showMap ? 'wf-open' : ''}`}
        aria-hidden={!showMap}
      >
        <div className="wf-map-inner">
          <div className="wf-map-card">
            <svg
              className="wf-svg"
              viewBox="0 0 520 202"
              width="520"
              height="202"
              role="img"
              aria-label="Context map linking saveTask() to callers, imports, tests, and Gemini"
            >
              {/* Connectors from saveTask() to caller/import/test */}
              <path
                d="M 260 44 C 260 64, 86 56, 86 80"
                pathLength={100}
                className={`wf-edge ${showNodes ? 'is-drawn' : ''}`}
              />
              <path
                d="M 260 44 L 260 80"
                pathLength={100}
                className={`wf-edge ${showNodes ? 'is-drawn' : ''}`}
              />
              <path
                d="M 260 44 C 260 64, 434 56, 434 80"
                pathLength={100}
                className={`wf-edge ${showNodes ? 'is-drawn' : ''}`}
              />

              {/* Connectors into Gemini (step 4) */}
              <path
                d="M 175 4 L 175 118 Q 175 142 244 154"
                pathLength={100}
                className={`wf-edge wf-edge-gemini ${showGemini ? 'is-drawn' : ''}`}
              />
              <path
                d="M 86 124 Q 112 146 232 154"
                pathLength={100}
                className={`wf-edge wf-edge-gemini ${showGemini ? 'is-drawn' : ''}`}
              />
              <path
                d="M 260 124 L 260 154"
                pathLength={100}
                className={`wf-edge wf-edge-gemini ${showGemini ? 'is-drawn' : ''}`}
              />
              <path
                d="M 434 124 Q 408 146 288 154"
                pathLength={100}
                className={`wf-edge wf-edge-gemini ${showGemini ? 'is-drawn' : ''}`}
              />

              {/* Top node: saveTask() */}
              <g className={`wf-node ${showNodes ? 'is-visible' : ''}`}>
                <rect x="192" y="8" width="136" height="36" rx="10" className="wf-node-rect wf-node-root" />
                <text x="260" y="31" textAnchor="middle" className="wf-node-title wf-node-title-accent">
                  saveTask()
                </text>
              </g>

              {/* Middle 3 nodes */}
              <g className={`wf-node wf-node-d1 ${showNodes ? 'is-visible' : ''}`}>
                <rect x="10" y="80" width="152" height="44" rx="10" className="wf-node-rect" />
                <text x="86" y="100" textAnchor="middle" className="wf-node-title">
                  routes/tasks.ts
                </text>
                <text x="86" y="116" textAnchor="middle" className="wf-node-sub">
                  caller
                </text>
              </g>

              <g className={`wf-node wf-node-d2 ${showNodes ? 'is-visible' : ''}`}>
                <rect x="188" y="80" width="144" height="44" rx="10" className="wf-node-rect" />
                <text x="260" y="100" textAnchor="middle" className="wf-node-title">
                  db/client.ts
                </text>
                <text x="260" y="116" textAnchor="middle" className="wf-node-sub">
                  import
                </text>
              </g>

              <g className={`wf-node wf-node-d3 ${showNodes ? 'is-visible' : ''}`}>
                <rect x="358" y="80" width="152" height="44" rx="10" className="wf-node-rect" />
                <text x="434" y="100" textAnchor="middle" className="wf-node-title">
                  save.test.ts
                </text>
                <text x="434" y="116" textAnchor="middle" className="wf-node-sub">
                  test
                </text>
              </g>

              {/* Bottom node: Gemini (step 4) */}
              <g className={`wf-node wf-gemini-node ${showGemini ? 'is-visible' : ''}`}>
                <rect x="196" y="152" width="128" height="40" rx="20" className="wf-node-rect wf-node-gemini" />
                <text x="260" y="177" textAnchor="middle" className="wf-node-title wf-node-title-accent">
                  Gemini
                </text>
              </g>

              {/* Traveling dots into Gemini (desktop active step 4 only; disabled under reduced motion) */}
              {showDots ? (
                <g className="wf-dots" aria-hidden="true">
                  <circle r="4" className="wf-dot wf-dot-line" />
                  <circle r="4" className="wf-dot wf-dot-left" />
                  <circle r="4" className="wf-dot wf-dot-mid" />
                  <circle r="4" className="wf-dot wf-dot-right" />
                </g>
              ) : null}

              {/* Static dots positioned cleanly on mobile static step 4 card */}
              {isStatic && step === 3 ? (
                <g aria-hidden="true">
                  <circle cx="175" cy="70" r="3.5" fill="#F97316" />
                  <circle cx="152" cy="141" r="3.5" fill="#F97316" />
                  <circle cx="260" cy="139" r="3.5" fill="#F97316" />
                  <circle cx="368" cy="141" r="3.5" fill="#F97316" />
                </g>
              ) : null}
            </svg>

            {/* Step 5 checklist */}
            <div
              className={`wf-checklist-wrap ${showChecklist ? 'wf-open' : ''}`}
              aria-hidden={!showChecklist}
            >
              <div className="wf-checklist-inner">
                <ul className="wf-checklist">
                  {CHECKLIST_ITEMS.map((item) => (
                    <li
                      key={item.label}
                      className={`wf-check-item ${item.pass ? 'is-good' : 'is-bad'}`}
                    >
                      <span>{item.label}</span>
                      {item.pass ? (
                        <Check size={15} strokeWidth={2} aria-hidden="true" />
                      ) : (
                        <X size={15} strokeWidth={2} aria-hidden="true" />
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function HowItWorksSection() {
  const [activeStep, setActiveStep] = React.useState(0);
  const [stageScale, setStageScale] = React.useState(1);
  const stepRefs = React.useRef<Array<HTMLElement | null>>([]);
  const stageScaleRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const nodes = stepRefs.current.filter((n): n is HTMLElement => n !== null);
    if (nodes.length === 0) return;

    const visible = new Set<number>();

    const pickClosestToCenter = () => {
      const targetY = window.innerHeight * 0.5;
      let bestIndex = -1;
      let bestDist = Infinity;

      const candidates =
        visible.size > 0
          ? Array.from(visible)
          : nodes.map((_, idx) => idx);

      for (const idx of candidates) {
        const el = nodes[idx];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const center = rect.top + rect.height / 2;
        const dist = Math.abs(center - targetY);
        if (dist < bestDist) {
          bestDist = dist;
          bestIndex = idx;
        }
      }

      if (bestIndex >= 0) {
        setActiveStep(bestIndex);
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const idx = Number((entry.target as HTMLElement).dataset.stepIndex);
          if (Number.isNaN(idx)) continue;
          if (entry.isIntersecting) {
            visible.add(idx);
          } else {
            visible.delete(idx);
          }
        }
        pickClosestToCenter();
      },
      {
        rootMargin: '-20% 0px -20% 0px',
        threshold: [0, 0.25, 0.5, 0.75, 1],
      },
    );

    nodes.forEach((node) => observer.observe(node));

    return () => observer.disconnect();
  }, []);

  React.useEffect(() => {
    const el = stageScaleRef.current;
    if (!el) return;

    const updateScale = () => {
      const available = window.innerHeight - 136;
      const naturalHeight = el.offsetHeight;
      if (available > 0 && naturalHeight > available) {
        setStageScale(Math.max(0.6, Number((available / naturalHeight).toFixed(3))));
      } else {
        setStageScale(1);
      }
    };

    updateScale();
    const ro = new ResizeObserver(updateScale);
    ro.observe(el);
    window.addEventListener('resize', updateScale);

    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateScale);
    };
  }, [activeStep]);

  return (
    <section id="how" className="landing-how-section">
      <h2 className="landing-h2">From pull request to comment</h2>

      {/* Desktop (>= 1024px): two columns, scrolling steps on left, sticky stage on right */}
      <div className="wf-desktop">
        <div className="wf-steps">
          {WORKFLOW_STEPS.map((step, index) => {
            const isActive = index === activeStep;
            return (
              <article
                key={step.title}
                ref={(el) => {
                  stepRefs.current[index] = el;
                }}
                data-step-index={index}
                className={`wf-step ${isActive ? 'is-active' : ''}`}
              >
                <h3 className="wf-step-title">{step.title}</h3>
                <p className="wf-step-body">{step.body}</p>
              </article>
            );
          })}
        </div>

        <div className="wf-stage-col">
          <div className="wf-stage-sticky">
            <div
              ref={stageScaleRef}
              className="wf-stage-scaler"
              style={
                stageScale < 1
                  ? { transform: `scale(${stageScale})`, transformOrigin: 'center center' }
                  : undefined
              }
            >
              <WorkflowStage step={activeStep} />
            </div>
          </div>
        </div>
      </div>

      {/* Below 1024px: no sticky stage, each step shows its text + small static state */}
      <div className="wf-mobile">
        {WORKFLOW_STEPS.map((step, index) => (
          <article key={step.title} className="wf-mobile-step">
            <div className="wf-mobile-copy">
              <h3 className="wf-mobile-title">{step.title}</h3>
              <p className="wf-mobile-body">{step.body}</p>
            </div>
            <WorkflowStage step={index} isStatic />
          </article>
        ))}
      </div>
    </section>
  );
}
