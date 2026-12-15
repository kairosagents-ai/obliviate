import { readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";

const [path, ...rest] = process.argv.slice(2);
if (!path) throw new Error("usage: approve.ts <survey.json> [--by=<name>] [note...]");
const by = rest.find((a) => a.startsWith("--by="))?.slice(5) || userInfo().username;
const note = rest.filter((a) => !a.startsWith("--by="));
const doc = JSON.parse(readFileSync(path, "utf8"));
if (!doc.notes || doc.notes.trim().length < 200) throw new Error("refusing to approve a survey with empty notes");
doc.approved = true;
doc.approval = { by, at: new Date().toISOString(), note: note.join(" ") };
writeFileSync(path, JSON.stringify(doc, null, 1));
console.log(`approved ${path} by ${doc.approval.by} at ${doc.approval.at}`);
