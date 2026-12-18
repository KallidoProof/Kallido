import { PvIcon } from "@/components/pv/icons";
import { useStory } from "@/components/pv/kit";
import { SAMPLE_HASH, shortHash } from "@/lib/sample-plan";
import "@/styles/story.css";

/** The five-step sequence with one plan carried through it: read, written, anchored, acted on, linked back. */
const LOOP = [
  { icon: "observe", name: "OBSERVE", lead: "Check the inputs.", desc: "Read the current limits and permissions.", carry: "limits" },
  { icon: "decision", name: "INTEND", lead: "State the plan.", desc: "Name the action and the rule behind it.", carry: "plan.json" },
  { icon: "anchor", name: "ANCHOR", lead: "Anchor its hash.", desc: "Wait for final status on Solana.", carry: "◆ Anchored" },
  { icon: "act", name: "ACT", lead: "Carry out the plan.", desc: "Keep the intent record ID.", carry: shortHash(SAMPLE_HASH) },
  { icon: "outcome", name: "LINK", lead: "Link the result.", desc: "Reference that ID in the outcome.", carry: "outcome" },
] as const;
const STEPS = [1500, 1500, 2000, 1500, 3200] as const;

export function LoopRun() {
  const { ref, phase } = useStory(STEPS);
  return (
    <div ref={ref} className="lp-loop lr" data-phase={phase}>
      <span className="lp-loop__lbl">Intend → Anchor → Act</span>
      <span className="lp-loop__lbl lp-loop__lbl--r">Publish only the details you choose</span>
      <div className="lp-loop__grid">
        <span className="lr-carry" style={{ ["--p" as string]: phase }} aria-hidden="true">
          <span key={phase} className={`lr-carry__chip${phase === 2 || phase === 3 ? " is-anchored" : ""}`}><span className="zo-t">{LOOP[phase].carry}</span></span>
        </span>
        {LOOP.map((step, i) => (
          <div key={step.name} className={`lp-loop__step${i === 2 ? " is-hi pv-loop-focus" : ""}${i === phase ? " is-on" : ""}${i < phase ? " is-past" : ""}`}>
            <span className="lp-loop__ib"><PvIcon name={step.icon} /></span>
            {i < 4 && <span className="lp-loop__conn" aria-hidden="true" />}
            <span className="lp-loop__n pv-loop-index">0{i + 1}</span>
            <h3 className="lp-loop__name">{step.name}</h3>
            <strong className="lp-loop__lead">{step.lead}</strong>
            <p className="lp-loop__desc pv-loop-detail">{step.desc}</p>
          </div>
        ))}
      </div>
      <svg className="lp-loop__back" viewBox="0 0 1000 30" preserveAspectRatio="none" aria-hidden="true">
        <path className="lr-back" d="M900 2V22H300V2" vectorEffect="non-scaling-stroke" />
        <path className="lr-back lr-back--on" d="M900 2V22H300V2" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="lp-loop__backlbl">↺ Follow the link from outcome to intent</div>
    </div>
  );
}
