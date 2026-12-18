import type { ComposeRequest } from "../ai/prompts";
import type { EmailDraft } from "../ai/types";
import type { EmailWriter, RefineRequest } from "../ai/writer";
import { scanContent, type ContentIssue } from "../policy/content";
import type { AuditRepo } from "../repos/audit";

/**
 * `EmailDraft` lives next to the writer; re-exported here so callers of the
 * compose service do not have to reach into the AI layer for a type.
 */
export type { EmailDraft };

export interface ComposedDraft {
  draft: EmailDraft;
  /** Content problems the policy engine would catch later. Surfaced early. */
  warnings: ContentIssue[];
}

export interface ComposeOutcome {
  drafts: ComposedDraft[];
  model: string;
  totalCostMicros: number;
}

export interface ComposeServiceDeps {
  writer: EmailWriter;
  audit: AuditRepo;
  /** Defaults to 1; the UI asks for up to 3. */
  maxVariations?: number;
}

/**
 * The composer's use cases: generate, refine, and leave a trace of both.
 *
 * Every generation is audited with the prompt, the model and the cost, as the
 * plan requires, so a sent email can be traced back to the instruction that
 * produced it. The body is deliberately not audited — it belongs to the
 * message row, and the audit log is the wrong place for recipient content.
 */
export function createComposeService(deps: ComposeServiceDeps) {
  const maxVariations = deps.maxVariations ?? 3;

  async function auditGeneration(
    action: "draft.generated" | "draft.refined",
    request: { prompt: string; tone?: string; length?: string },
    outcome: { model: string; costMicros: number; warnings: ContentIssue[] },
    extra: Record<string, unknown> = {},
  ) {
    await deps.audit.record({
      actor: "system",
      action,
      detail: {
        prompt: truncate(request.prompt, 500),
        model: outcome.model,
        costMicros: outcome.costMicros,
        tone: request.tone ?? null,
        length: request.length ?? null,
        warnings: outcome.warnings.map((warning) => warning.code),
        ...extra,
      },
    });
  }

  return {
    async generate(
      request: ComposeRequest,
      options: { isReply?: boolean } = {},
    ): Promise<ComposeOutcome> {
      const variations = Math.min(
        maxVariations,
        Math.max(1, Math.floor(request.variations ?? 1)),
      );

      let results;
      try {
        results = await deps.writer.generate(
          { ...request, variations },
          { isReply: options.isReply },
        );
      } catch (error) {
        await deps.audit.record({
          actor: "system",
          action: "draft.failed",
          detail: {
            prompt: truncate(request.prompt, 500),
            reason: error instanceof Error ? error.message : "unknown error",
          },
        });
        throw error;
      }

      const drafts = results.map((result) => ({
        draft: result.draft,
        warnings: scanContent(result.draft),
      }));

      const totalCostMicros = results.reduce(
        (sum, result) => sum + result.costMicros,
        0,
      );
      const model = results[0]?.model ?? "unknown";

      await auditGeneration(
        "draft.generated",
        request,
        { model, costMicros: totalCostMicros, warnings: flatWarnings(drafts) },
        {
          variations: drafts.length,
          grounded: groundingKinds(request.grounding),
          questions: drafts.reduce(
            (sum, item) => sum + item.draft.questions.length,
            0,
          ),
        },
      );

      return { drafts, model, totalCostMicros };
    },

    async refine(request: RefineRequest): Promise<ComposedDraft & { costMicros: number; model: string }> {
      let result;
      try {
        result = await deps.writer.refine(request);
      } catch (error) {
        await deps.audit.record({
          actor: "system",
          action: "draft.failed",
          detail: {
            prompt: truncate(request.instruction, 500),
            reason: error instanceof Error ? error.message : "unknown error",
          },
        });
        throw error;
      }

      const warnings = scanContent(result.draft);

      await auditGeneration(
        "draft.refined",
        { prompt: request.instruction },
        { model: result.model, costMicros: result.costMicros, warnings },
      );

      return {
        draft: result.draft,
        warnings,
        model: result.model,
        costMicros: result.costMicros,
      };
    },
  };
}

export type ComposeService = ReturnType<typeof createComposeService>;

function flatWarnings(drafts: ComposedDraft[]): ContentIssue[] {
  const seen = new Set<string>();
  const all: ContentIssue[] = [];

  for (const item of drafts) {
    for (const warning of item.warnings) {
      if (seen.has(warning.code)) continue;
      seen.add(warning.code);
      all.push(warning);
    }
  }

  return all;
}

function groundingKinds(grounding: ComposeRequest["grounding"]): string[] {
  if (!grounding) return [];
  const kinds: string[] = [];
  if (grounding.contact) kinds.push("contact");
  if (grounding.thread) kinds.push("thread");
  if (grounding.file) kinds.push("file");
  if (grounding.facts) kinds.push("facts");
  return kinds;
}

function truncate(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}…`;
}
