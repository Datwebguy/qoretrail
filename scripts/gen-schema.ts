import { writeFileSync } from "node:fs";
import { reportJsonSchema } from "../src/domain/report.js";

writeFileSync("docs/report.schema.v1.json", JSON.stringify(reportJsonSchema(), null, 2) + "\n");
console.log("wrote docs/report.schema.v1.json");
