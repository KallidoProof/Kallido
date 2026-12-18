import { requestErrorMessage } from "@/lib/api-error";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Plus, Loader2, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type Fleet, SLUG_REGEX } from "@/components/pv/fleet-membership";

interface CreateFleetFormProps {
  onCreated: () => void;
}

export function CreateFleetForm({ onCreated }: CreateFleetFormProps) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [open, setOpen] = useState(false);

  const createMutation = useMutation({
    mutationFn: async () => {
      const fleetSlug = slug.trim().toLowerCase();
      const body = { name: name.trim(), slug: fleetSlug || undefined };
      const res = await apiRequest("POST", "/v1/fleets", body);
      return res.json();
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["/v1/fleets"] });
      toast({ title: "Fleet created", description: `"${data.fleet.name}" is ready. Add members below.` });
      setName("");
      setSlug("");
      setOpen(false);
      onCreated();
    },
    onError: (err: Error) => {
      const msg = requestErrorMessage(err, "Request failed.");
      toast({ title: "Failed to create fleet", description: msg, variant: "destructive" });
    },
  });

  const slugInvalid = slug.trim().length > 0 && !SLUG_REGEX.test(slug.trim().toLowerCase());

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="pv-btn pv-btn--accent"
      >
        <Plus />
        <span className="zo-t">New fleet</span>
      </button>
    );
  }

  return (
    <section className="fl-create" aria-labelledby="fl-create-title">
      <div className="fl-create__head">
        <h2 id="fl-create-title" className="fl-create__t">Create a fleet</h2>
        <button type="button" className="fl-icon-btn fl-icon-btn--sm" onClick={() => setOpen(false)} aria-label="Close">
          <X />
        </button>
      </div>
      <div className="fl-field">
        <Label htmlFor="fleet-name">Fleet name</Label>
        <Input
          id="fleet-name"
          placeholder="Acme Agents"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div className="fl-field">
        <Label htmlFor="fleet-slug">
          Slug <span className="fl-muted">(optional — auto-derived from name)</span>
        </Label>
        <Input
          id="fleet-slug"
          placeholder="acme-agents"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          className="font-mono text-sm"
        />
        {slugInvalid && (
          <p className="fl-field__err">
            Use 3–60 lowercase letters, digits and hyphens. The first and last characters must be letters or digits.
          </p>
        )}
      </div>

      <div className="fl-row-btns">
        <button
          type="button"
          className="pv-btn pv-btn--accent pv-btn--sm"
          disabled={name.trim().length < 2 || slugInvalid || createMutation.isPending}
          onClick={() => createMutation.mutate()}
        >
          {createMutation.isPending && <Loader2 className="animate-spin" />}
          <span className="zo-t">Create fleet</span>
        </button>
        <button type="button" className="pv-btn pv-btn--ghost pv-btn--sm" onClick={() => setOpen(false)}>
          <span className="zo-t">Cancel</span>
        </button>
      </div>
    </section>
  );
}
