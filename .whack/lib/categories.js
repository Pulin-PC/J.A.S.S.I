// The wHACKiest commit convention: <prefix>: <description>
export const CATEGORIES = [
  { type: "whack", purpose: "New features", verb: "add" },
  { type: "unbreak", purpose: "Bug fixes", verb: "fix" },
  { type: "polish", purpose: "UI/UX improvements", verb: "improve" },
  { type: "brainwave", purpose: "AI/ML implementations", verb: "implement" },
  { type: "experiment", purpose: "Experiments and prototypes", verb: "try" },
  { type: "blueprint", purpose: "Architecture and refactoring", verb: "restructure" },
  { type: "scribble", purpose: "Documentation", verb: "update" },
  { type: "tune", purpose: "Performance improvements", verb: "speed up" },
  { type: "checkpoint", purpose: "Testing and validation", verb: "test" },
];

export const TYPES = CATEGORIES.map(c => c.type);
export const byType = Object.fromEntries(CATEGORIES.map(c => [c.type, c]));

// "type: description" or "type(scope): description"
export const HEADER_RE = new RegExp(`^(${TYPES.join("|")})(\\([^)]+\\))?!?: \\S.*`);

// Messages Git writes itself: never touch or reject them
export const PASSTHROUGH_RE = /^(Merge |Revert "|fixup! |squash! |amend! |Initial commit$)/;

export function isValidHeader(line) {
  return HEADER_RE.test(line) || PASSTHROUGH_RE.test(line);
}

// Strip a conventional-commit or wrong prefix ("fix: x", "feat(ui): x") so we can re-prefix
export function stripPrefix(line) {
  return line.replace(/^[a-z]+(\([^)]+\))?!?:\s*/i, "");
}
