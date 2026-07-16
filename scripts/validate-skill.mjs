import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skillName = "bootstrap-agent-friendly-project";
const skillRoot = path.join(root, "skills", skillName);
const requiredFiles = [
  "SKILL.md",
  "agents/openai.yaml",
  "references/project-entry-contract.md",
  "references/agent-ready-handoff.md"
];

for (const relative of requiredFiles) {
  const info = await stat(path.join(skillRoot, relative));
  assert.equal(info.isFile(), true, `Skill resource must be a regular file: ${relative}`);
}

const skill = await readFile(path.join(skillRoot, "SKILL.md"), "utf8");
assert.doesNotMatch(skill, /\[TODO(?::|\])/i, "SKILL.md still contains a TODO placeholder");
const frontmatter = skill.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
assert.ok(frontmatter, "SKILL.md must start with YAML frontmatter");
const name = frontmatter[1].match(/^name:\s*(.+)$/m)?.[1]?.trim();
const description = frontmatter[1].match(/^description:\s*(.+)$/m)?.[1]?.trim();
assert.equal(name, skillName, "Skill frontmatter name must match its directory");
assert.ok(description && description.length >= 40 && description.length <= 1024, "Skill description must be informative and at most 1024 characters");
assert.match(description, /new|starting|scaffold|新项目/i, "Skill description must identify its new-project trigger");

for (const requiredText of ["references/project-entry-contract.md", "references/agent-ready-handoff.md"]) {
  assert.ok(skill.includes(requiredText), `SKILL.md must reference ${requiredText}`);
}

const contract = await readFile(path.join(skillRoot, "references", "project-entry-contract.md"), "utf8");
for (const marker of ["<!-- agent-friendly-bootstrap:start -->", "<!-- agent-friendly-bootstrap:end -->"]) {
  assert.ok(contract.includes(marker), `Project entry contract must define ${marker}`);
}

const openai = await readFile(path.join(skillRoot, "agents", "openai.yaml"), "utf8");
for (const field of ["display_name", "short_description", "default_prompt"]) {
  assert.match(openai, new RegExp(`^\\s*${field}:\\s*\\S`, "m"), `agents/openai.yaml is missing ${field}`);
}
assert.doesNotMatch(openai, /\[TODO(?::|\])/i, "agents/openai.yaml still contains a TODO placeholder");

console.log(JSON.stringify({
  ok: true,
  skill: skillName,
  files: requiredFiles
}, null, 2));
