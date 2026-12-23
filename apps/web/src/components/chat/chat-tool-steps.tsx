"use client";

import { useId, useState } from "react";
import { useI18n } from "@kqa/i18n";
import { Button } from "@kqa/ui/components/button";
import { CheckCircle2, ChevronDown, Loader2 } from "lucide-react";
import type { ToolStepEvent } from "@/lib/chat-stream";
import { getToolStepLabelKey } from "@/lib/chat-workspace-tools";

export function ChatToolSteps({ steps }: { steps: ToolStepEvent[] }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const stepsId = useId();

  if (steps.length === 0) return null;

  return (
    <div className="overflow-hidden rounded-lg border border-border/60 bg-muted/20 text-xs">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-8 w-full justify-start rounded-none px-2.5 text-xs font-normal text-muted-foreground hover:bg-muted/50 hover:text-foreground"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-controls={stepsId}
      >
        <ChevronDown
          aria-hidden="true"
          className={`transition-transform ${expanded ? "" : "-rotate-90"}`}
        />
        {t("执行工具")}
        <span className="ml-auto tabular-nums">{steps.length}</span>
      </Button>
      {expanded && (
        <ol id={stepsId} className="space-y-1.5 border-t border-border/60 px-2.5 py-2">
          {steps.map((step, index) => (
            <li key={`${step.name}-${index}`} className="flex items-start gap-2">
              {step.status === "running" ? (
                <Loader2 aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 animate-spin text-primary" />
              ) : (
                <CheckCircle2 aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-primary" />
              )}
              <div className="min-w-0">
                <span className="font-medium">{t(getToolStepLabelKey(step.name))}</span>
                {step.summary && (
                  <p className="mt-0.5 break-words text-muted-foreground">{step.summary}</p>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
