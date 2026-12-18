import { useState, type FormEvent } from "react";
import { useLocation } from "wouter";
import { trackEvent } from "@/lib/analytics";
import { parsePublicRecordId } from "@/lib/record-lookup";

export function RecordLookupForm() {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [, navigate] = useLocation();

  const openRecord = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const id = parsePublicRecordId(value, window.location.origin);
    if (!id) {
      setError("Enter a record ID or a public Kallido record URL.");
      return;
    }
    setError("");
    trackEvent("record.lookup.submitted", { location: "landing" });
    navigate(`/record/${encodeURIComponent(id)}`);
  };

  return (
    <form onSubmit={openRecord} className="pv-lookup" data-testid="form-record-lookup">
      <label htmlFor="record-lookup" className="pv-mono-caps pv-lookup__label">
        Record link or ID
      </label>
      <div className="pv-lookup__row">
        <input
          id="record-lookup"
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            if (error) setError("");
          }}
          placeholder="Paste a record link or ID"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "record-lookup-error" : undefined}
          className="pv-lookup__input"
          data-testid="input-record-lookup"
        />
        <button type="submit" disabled={!value.trim()} className="pv-btn pv-btn--ink" data-testid="button-open-record">
          <span className="zo-t">Open record</span><span className="pv-arr">→</span>
        </button>
      </div>
      {error && (
        <p id="record-lookup-error" role="alert" className="pv-lookup__error">
          {error}
        </p>
      )}
    </form>
  );
}
