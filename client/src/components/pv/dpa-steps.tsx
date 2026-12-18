import { PvIcon } from "@/components/pv/icons";
import { HashText } from "@/components/pv/hash-text";
import { useStory } from "@/components/pv/kit";
import { SAMPLE_HASH, SAMPLE_OUTCOME_HASH, SAMPLE_PLAN, shortHash } from "@/lib/sample-plan";
import "@/styles/landing.css";
import "@/styles/story.css";

/**
 * One decision told across three cards: the plan is written, its hash is
 * computed and lands on the ledger, then the action runs and links back.
 */
const TYPE = 0, CHECK = 1, HASH = 2, WRITE = 3, FINAL = 4, ACT = 5, LINK = 6;
const STEPS = [2100, 800, 1500, 900, 1300, 1300, 3000] as const;

function Arrow({ lit }: { lit: boolean }) {
  return (
    <svg className={`lp-steps__arrow st-arrow${lit ? " is-lit" : ""}`} viewBox="0 0 28 28" aria-hidden="true">
      <path d="M2 14h20" stroke="currentColor" strokeWidth="1.5" /><path d="M20 9l7 5-7 5z" fill="currentColor" />
    </svg>
  );
}

export function DecideProveActSteps() {
  const { ref, phase } = useStory(STEPS, { from: LINK });
  const live = phase <= CHECK ? 0 : phase <= FINAL ? 1 : 2;
  const card = (i: number) => `lp-step st-card${i === live ? " is-live" : ""}`;

  return (
    <div ref={ref} className="lp-steps" data-phase={phase}>
      <article className={card(0)}>
        <div className="lp-step__top"><span className="lp-step__big">01</span><span className="pv-tag pv-tag--q"><span className="zo-t">Intend</span></span></div>
        <h3 className="lp-step__t">Write the plan</h3>
        <p className="lp-step__p">Name the action, the limits that apply, and the rationale you can share.</p>
        <div className="lp-step__inset">
          <div className="st-box" aria-hidden="true">
            <div className={`st-sheet${phase === TYPE ? " is-typing" : " is-checked"}`}>
              <div className="st-sheet__h"><span className="zo-t">plan.json</span></div>
              {SAMPLE_PLAN.map(([key, value], i) => (
                <div key={key} className="st-sheet__r" style={{ ["--i" as string]: i }}>
                  <span className="st-sheet__k zo-t">{key}</span>
                  <span className="st-sheet__v"><span className="zo-t">{value}</span></span>
                  <PvIcon name="check" className="st-sheet__c" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </article>

      <Arrow lit={phase === HASH} />

      <article className={card(1)}>
        <div className="lp-step__top"><span className="lp-step__big">02</span><span className="pv-tag pv-tag--warn-fill"><span className="zo-t">Anchor</span></span></div>
        <h3 className="lp-step__t">Wait for a final record</h3>
        <p className="lp-step__p">Compute SHA-256 on your device. Submit the hash and check that the record reaches final status.</p>
        <div className="lp-step__inset">
          <div className="st-box st-box--hash" aria-hidden="true">
            <div className="st-hash">
              <span className="st-cap zo-t">sha-256</span>
              <HashText value={SAMPLE_HASH} state={phase < HASH ? "blank" : phase === HASH ? "running" : "done"} />
            </div>
            <div className={`st-chain${phase >= WRITE ? " is-written" : ""}${phase >= FINAL ? " is-final" : ""}`}>
              <div className="st-chain__row">{Array.from({ length: 7 }, (_, i) => <i key={i} />)}</div>
              <b className="st-chain__new"><PvIcon name="check" /></b>
              <span className="st-chain__slot zo-t">slot 418,206,511</span>
              <span className="st-chain__final"><span className="zo-t">final</span></span>
            </div>
          </div>
        </div>
      </article>

      <Arrow lit={phase === ACT} />

      <article className={`${card(2)} lp-step--ok`}>
        <div className="lp-step__top"><span className="lp-step__big">03</span><span className="pv-tag pv-tag--fill"><span className="zo-t">✓ Final</span></span></div>
        <h3 className="lp-step__t">Act and link the result</h3>
        <p className="lp-step__p">Run the action. Anchor the outcome with the intent record ID so a reviewer can follow the link.</p>
        <div className="lp-step__inset">
          <div className={`st-box st-box--link${phase >= FINAL ? " is-ready" : ""}${phase >= ACT ? " is-acting" : ""}${phase >= LINK ? " is-linked" : ""}`} aria-hidden="true">
            <div className="st-rec st-rec--in"><span className="st-cap zo-t">intent</span><span className="st-rec__id zo-t">{shortHash(SAMPLE_HASH)}</span></div>
            <div className="st-rail"><span className="st-pay"><span className="zo-t">1,200 USDC</span></span></div>
            <div className="st-rec st-rec--out"><span className="st-cap zo-t">outcome</span><span className="st-rec__id zo-t">{shortHash(SAMPLE_OUTCOME_HASH)}</span></div>
            <svg className="st-back" viewBox="0 0 300 52" preserveAspectRatio="none"><path d="M248 2V34H52V10" vectorEffect="non-scaling-stroke" /></svg>
            <span className="st-back__head" />
            <span className="st-back__l"><PvIcon name="verify" /><span className="zo-t">outcome → intent ID</span></span>
          </div>
        </div>
      </article>
    </div>
  );
}
