import { readFileSync } from "node:fs";

export type Rule = {
  key: string;
  group: "people" | "organisations" | "places" | "dates" | "identifiers";
  label: string;
  control: "fixed" | "list" | "select";
  options?: { value: string; label: string }[];
  default: unknown;
  stages: string[];
  text: (v: any) => string;
};

export const RULES: Rule[] = [
  { key: "people.all", group: "people", label: "every person is PHI", control: "fixed", default: true, stages: ["survey", "locate"], text: () => "every person is an identifier, whatever their role" },
  { key: "people.exempt_roles", group: "people", label: "except these roles", control: "list", default: [], stages: ["survey", "locate"], text: (v: string[]) => (v.length ? `except people in these roles, who are kept: ${v.join(", ")}` : "") },
  { key: "people.first_letter", group: "people", label: "fake first names", control: "select", options: [{ value: "keep", label: "keep the real first letter, so initials still match" }, { value: "free", label: "may start with any letter" }], default: "keep", stages: ["map"], text: () => "" },
  { key: "organisations.tied", group: "organisations", label: "any organisation tied to a subject is PHI", control: "fixed", default: true, stages: ["survey", "locate"], text: () => "any organisation tied to a subject is an identifier" },
  { key: "organisations.exempt_kinds", group: "organisations", label: "except these kinds", control: "list", default: ["health insurers and government payer programs such as Medicare or Medicaid"], stages: ["survey", "locate"], text: (v: string[]) => (v.length ? `except these kinds, which are kept: ${v.join(", ")}` : "") },
  { key: "organisations.exempt_details", group: "organisations", label: "and their identifiers and contact details", control: "select", options: [{ value: "keep", label: "are kept with them" }, { value: "replace", label: "are still replaced" }], default: "replace", stages: ["survey", "locate", "verify"], text: (v: string) => (v === "keep" ? "an exempt organisation's own identifiers, phone numbers and web addresses are kept with it" : "an exempt organisation's identifiers, phone numbers and web addresses are still identifiers") },
  { key: "places.below_state", group: "places", label: "anything finer than a state is PHI", control: "fixed", default: true, stages: ["survey", "locate"], text: () => "any place finer than a state is an identifier" },
  { key: "places.zip", group: "places", label: "ZIP codes become", control: "select", options: [{ value: "fake", label: "a fake ZIP of the same state" }, { value: "zip3", label: "the first three digits (802xx)" }, { value: "hide", label: "xxxxx" }], default: "fake", stages: ["map"], text: (v: string) => (v === "fake" ? "" : v === "zip3" ? "ZIP codes are cut to their first three digits" : "ZIP codes are hidden") },
  { key: "dates.shift", group: "dates", label: "every date with a day shifts by the same amount", control: "fixed", default: true, stages: ["survey", "locate", "map"], text: () => "every date that carries a day is an item" },
  { key: "dates.unit", group: "dates", label: "measured in whole", control: "select", options: [{ value: "weeks", label: "weeks: weekdays and day gaps stay, a month word can land a month off its dated entries" }, { value: "months", label: "months: month words and dated entries always agree, weekdays change" }], default: "weeks", stages: ["map"], text: (v: string) => (v === "months" ? "dates move by whole months, the day of the month kept" : "") },
  { key: "dates.precision", group: "dates", label: "and is written as", control: "select", options: [{ value: "shift", label: "the shifted full date" }, { value: "month", label: "month and year only" }, { value: "year", label: "year only" }], default: "shift", stages: ["map"], text: (v: string) => (v === "shift" ? "" : v === "month" ? "dates are reduced to month and year" : "dates are reduced to the year") },
  { key: "dates.machine_stamps", group: "dates", label: "machine print and fax stamps", control: "select", options: [{ value: "shift", label: "shift too" }, { value: "keep", label: "stay as they are" }], default: "shift", stages: ["survey", "locate"], text: (v: string) => (v === "shift" ? "print and fax stamps included" : "machine print and fax stamps excluded") },
  { key: "identifiers.all", group: "identifiers", label: "every number or code issued to a person or their record by an outside system is PHI", control: "fixed", default: true, stages: ["survey", "locate"], text: () => "every number or code issued to a person or their record by a system outside this folder is an identifier: member, record, claim, authorization, account, license and similar numbers, phones, faxes, emails; numbers the folder assigns to its own contents (counters, sequence numbers, indexes, positions) are not" },
];

export type Values = Record<string, unknown>;
export const defaults = (): Values => Object.fromEntries(RULES.map((r) => [r.key, r.default]));
export const schema = () => RULES.map(({ text, ...r }) => r);

const fromNested = (p: any): Values => {
  const v = defaults();
  if (p?.people?.exempt_roles) v["people.exempt_roles"] = p.people.exempt_roles;
  if (p?.organisations?.exempt_kinds) v["organisations.exempt_kinds"] = p.organisations.exempt_kinds;
  if (p?.dates?.machine_stamps) v["dates.machine_stamps"] = p.dates.machine_stamps;
  return v;
};

export const normalise = (input: any): Values => {
  const v = defaults();
  const src = input?.values ?? (input && typeof input === "object" && !("people" in input) ? input : null);
  if (!src) return input?.people || input?.organisations || input?.dates ? fromNested(input) : v;
  for (const r of RULES) {
    if (r.control === "fixed" || !(r.key in src)) continue;
    const x = src[r.key];
    if (r.control === "list") v[r.key] = (Array.isArray(x) ? x : String(x ?? "").split(",")).map((s) => String(s).trim()).filter(Boolean).slice(0, 50);
    else if (r.control === "select") v[r.key] = r.options!.some((o) => o.value === x) ? x : r.default;
  }
  return v;
};

export const load = (file?: string): { source: string; values: Values } => ({ source: file ? `operator:${file}` : "default", values: file ? normalise(JSON.parse(readFileSync(file, "utf8"))) : defaults() });
export const valuesOf = (surveyPolicy: any): Values => normalise(surveyPolicy);
export const policyGroups = (values: Values): [string, string][] => {
  const groups = new Map<string, string[]>();
  for (const r of RULES) { const t = r.text(values[r.key] ?? r.default); if (t) groups.set(r.group, [...(groups.get(r.group) ?? []), t]); }
  return [...groups.entries()].map(([g, ts]) => [g, ts.join(", ")]);
};
export const policyText = (values: Values) => policyGroups(values).map(([g, t]) => `${g}: ${t}`).join("; ");
