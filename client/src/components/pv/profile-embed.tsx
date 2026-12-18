import { copyToClipboard } from "@/lib/hashUtils";
import { Copy, CheckCircle2, ChevronDown, ChevronUp, Code2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useState } from "react";

export function BadgeEmbedPanel({ wallet }: { wallet: string }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState("");
  const { toast } = useToast();

  const previewUrl = `${typeof window !== "undefined" ? window.location.origin : "https://kallido.xyz"}/badge/agent/${wallet}.svg`;
  const canonicalOrigin = "https://kallido.xyz";
  const snippetBadgeUrl = `${canonicalOrigin}/badge/agent/${wallet}.svg`;
  const snippetLinkUrl = `${canonicalOrigin}/agent/${wallet}`;
  const markdownSnippet = `[![Kallido Track Record](${snippetBadgeUrl})](${snippetLinkUrl})`;
  const scriptSnippet = `<script src="${canonicalOrigin}/widget/agent/${wallet}.js"></script>`;

  async function copySnippet(label: string, snippet: string) {
    if (!await copyToClipboard(snippet)) {
      toast({ title: "Copy failed", description: "Could not access clipboard.", variant: "destructive" });
      return;
    }
    setCopied(snippet);
    toast({ title: "Copied!", description: `${label} copied to clipboard` });
    setTimeout(() => setCopied(current => current === snippet ? "" : current), 2000);
  }

  return (
    <Card>
      <CardContent className="pt-5 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 rounded-md bg-[#0d1117] px-3 py-2">
              <img
                src={previewUrl}
                alt="Kallido Track Record badge"
                className="h-7 block"
              />
            </div>
            <div className="space-y-0.5">
              <p className="text-sm font-medium">Track Record badge</p>
              <p className="text-xs text-muted-foreground">For READMEs and websites</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
            <Code2 size={14} /> Embed {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </Button>
        </div>
        {expanded && [
          ["Markdown — GitHub README", "Markdown snippet", markdownSnippet],
          ["HTML widget — websites & docs", "Script tag", scriptSnippet],
        ].map(([title, label, snippet]) => <section key={label} className="mt-4 border-t pt-4">
          <h3 className="text-xs font-medium">{title}</h3>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate text-xs">{snippet}</code>
            <Button size="icon" variant="ghost" onClick={() => copySnippet(label, snippet)} aria-label={`Copy ${label.toLowerCase()}`}>
              {copied === snippet ? <CheckCircle2 size={16} /> : <Copy size={16} />}
            </Button>
          </div>
        </section>)}
      </CardContent>
    </Card>
  );
}
