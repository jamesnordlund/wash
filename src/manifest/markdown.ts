import type { WashManifest } from "./index.js";

function section(title: string, body: string): string {
  return `## ${title}\n\n${body}\n`;
}

function bullets(items: string[]): string {
  if (items.length === 0) return "_none_";
  return items.map((i) => `- ${i}`).join("\n");
}

export function renderMarkdown(m: WashManifest): string {
  const parts: string[] = [];
  parts.push(`# Wash Manifest (v${m.version})\n`);
  parts.push(`- created_at: ${m.created_at}`);
  parts.push(`- mode: ${m.mode}`);
  parts.push(
    `- source_session: ${m.source_session.type} ${m.source_session.path ?? "(stdin)"}`,
  );
  parts.push(
    `- whitewashed_session: ${m.whitewashed_session.session_id ?? "(none)"}`,
  );
  parts.push(
    `- resume_command: ${m.whitewashed_session.resume_command ?? "(none)"}\n`,
  );

  parts.push(
    section(
      "Boundary",
      [
        `- strategy: ${m.boundary.strategy}`,
        `- selected_boundary_id: ${m.boundary.selected_boundary_id}`,
        `- confidence: ${m.boundary.confidence}`,
        `- preserve_through: ${m.boundary.preserve_through.message_index} (${m.boundary.preserve_through.summary})`,
        `- remove_from: ${m.boundary.remove_from.message_index} (${m.boundary.remove_from.summary})`,
      ].join("\n"),
    ),
  );

  parts.push(section("Verified facts", bullets(m.verified_facts.map((f) => f.claim))));
  parts.push(section(
    "Evidence-backed active claims",
    bullets(m.evidence_backed_claims.map((claim) =>
      `${claim.id} [${claim.origin}] ${claim.text}`,
    )),
  ));
  parts.push(
    section("Failed paths to avoid", bullets(m.failed_paths_to_avoid.map((p) => p.path))),
  );
  parts.push(section("Open questions", bullets(m.open_questions)));
  parts.push(section("Relevant files", bullets(m.relevant_files)));
  parts.push(
    section(
      "Disk reconciliation",
      `working_tree_contains_failed_path_changes: ${m.disk_reconciliation.working_tree_contains_failed_path_changes}; action_taken: ${m.disk_reconciliation.action_taken}`,
    ),
  );
  parts.push(
    section(
      "Replacement tail (synthetic user message)",
      m.replacement_tail.synthetic_user_message,
    ),
  );

  return parts.join("\n") + "\n";
}
