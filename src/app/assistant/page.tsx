"use client";

import { Cpu, ShieldCheck } from "lucide-react";
import { DemoDataBanner } from "@/components/shared/DemoDataBanner";
import { ChatWindow } from "@/components/assistant/ChatWindow";
import { Card, CardContent } from "@/components/ui/card";

export default function AssistantPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[var(--ca-text)]">
          AI Assistant
        </h1>
        <p className="text-sm text-[var(--ca-text-muted)]">
          ClearAir Intelligence — conversational air quality interpretation
          backed by source-grounded demo telemetry
        </p>
      </div>

      <DemoDataBanner contextNote="Phase 1 uses a clearly labelled local simulated assistant behind AssistantProvider. Simulated responses do not call Amazon Bedrock." />

      <div className="grid gap-6 xl:grid-cols-4">
        <div className="xl:col-span-3">
          <ChatWindow />
        </div>

        <div className="space-y-4">
          <Card>
            <CardContent className="space-y-3 p-5 text-xs">
              <div className="flex items-center gap-2 font-semibold text-[var(--ca-text)]">
                <Cpu className="h-4 w-4 text-cyan-400" />
                <span>Service Architecture</span>
              </div>
              <p className="leading-relaxed text-[var(--ca-text-muted)]">
                UI components communicate exclusively with the{" "}
                <code className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[11px] text-cyan-300">
                  AIService
                </code>{" "}
                interface in{" "}
                <code className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[11px] text-cyan-300">
                  ai.service.ts
                </code>
                .
              </p>
              <p className="leading-relaxed text-[var(--ca-text-muted)]">
                In a future AWS phase, Amazon Bedrock + RAG over DynamoDB
                telemetry can implement{" "}
                <code className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[11px] text-cyan-300">
                  AIService
                </code>{" "}
                without rewriting chat presentation components.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-2.5 p-5 text-xs">
              <div className="flex items-center gap-2 font-semibold text-[var(--ca-text)]">
                <ShieldCheck className="h-4 w-4 text-teal-400" />
                <span>Grounded Guardrails</span>
              </div>
              <ul className="list-disc space-y-1.5 pl-4 text-[var(--ca-text-muted)]">
                <li>Cites exact demo stations and observation timestamps.</li>
                <li>Flags missing sensor channels explicitly.</li>
                <li>Never marks delayed stations as live conditions.</li>
                <li>Never claims simulated replies originate from Bedrock.</li>
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
