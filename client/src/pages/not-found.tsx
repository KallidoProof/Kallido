import { Link } from "wouter";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { PvIcon } from "@/components/pv/icons";
import { Mascot } from "@/components/pv/mascot";
import "@/styles/public-pages.css";

function MissingBlock() {
  return (
    <svg className="pp-404__chain" viewBox="0 0 540 120" role="img" aria-label="One missing entry in a line of blocks">
      <line x1="0" y1="60" x2="540" y2="60" className="pp-404__axis" />
      {[20, 110, 200].map((x) => (
        <rect key={x} x={x} y="34" width="52" height="52" className="pp-404__blk" />
      ))}
      <rect x="290" y="34" width="52" height="52" className="pp-404__gap" />
      <text x="316" y="66" className="pp-404__q">?</text>
      {[380, 470].map((x) => (
        <rect key={x} x={x} y="34" width="52" height="52" className="pp-404__blk is-ghost" />
      ))}
    </svg>
  );
}

export default function NotFound() {
  return (
    <div className="pp-page pp-404">
      <PublicSiteHeader paper />
      <main id="main-content" tabIndex={-1} className="pp-404__main">
        <div className="pp-404__card">
          <Mascot className="pp-404__cat" />
          <MissingBlock />
          <h1 className="pp-404__t">404</h1>
          <p className="pp-404__p">404 · Nothing was stamped at this address</p>
          <Link href="/" className="pv-btn pv-btn--accent">
            <PvIcon name="arrow" className="pp-404__back" />
            <span className="zo-t">Back to home</span>
          </Link>
        </div>
      </main>
      <PublicSiteFooter />
    </div>
  );
}
