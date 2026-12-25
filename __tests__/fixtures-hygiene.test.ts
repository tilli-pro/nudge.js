import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RECORDABLE } from "../scripts/record-fixtures.js";
import {
  FIXTURE_SOURCE,
  FIXTURES_DIR,
  type Fixture,
  findHygieneViolations,
  findServerReferences,
  loadFixture,
  loadFixtures,
  PERMANENTLY_DERIVED,
  placeholderId,
} from "./helpers/fixtures.js";

const ROOT = resolve(import.meta.dirname, "..");
const EMAIL = "recipient-1@example.com";
const PHONE = "+15550100001";
const FIXTURE_NAME = /^[a-z]+(\.[a-z]+)?\.[a-z0-9-]+$/;
// A line of a file, alone or as a range; a date is not one.
const LINE_NUMBERS = /:\d|(?<![\d-])\d+-\d+(?![\d-])/;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

const FILES = [
  ...readdirSync(FIXTURES_DIR)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => `fixtures/${file}`),
  "README.md",
];

// Everything a reader of the repository or of the package can open, this
// file and the helper that holds the patterns included.
const TEXT_FILE = /\.(ts|js|mjs|json|jsonc|md|sh|yml|yaml)$/;
const ROOT_TEXT_FILE = /^(LICENSE|\.gitignore|\.tool-versions)$/;

function textFiles(dir: string): string[] {
  return readdirSync(resolve(ROOT, dir), { withFileTypes: true })
    .flatMap((entry) => {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return textFiles(path);
      return TEXT_FILE.test(entry.name) ? [path] : [];
    })
    .sort();
}

// The lock file is left out: it is generated, and names packages only.
const ROOT_FILES = readdirSync(ROOT, { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isFile() &&
      (TEXT_FILE.test(entry.name) || ROOT_TEXT_FILE.test(entry.name)),
  )
  .map((entry) => entry.name)
  .filter((name) => name !== "README.md" && name !== "pnpm-lock.yaml")
  .sort();

const PUBLIC_FILES = [
  ...FILES,
  ...ROOT_FILES,
  ...textFiles("src"),
  ...textFiles("scripts"),
  ...textFiles("__tests__"),
  ...textFiles(".changeset"),
  ...textFiles(".github"),
];

function read(file: string): string {
  return readFileSync(resolve(ROOT, file), "utf8");
}

describe("public content", () => {
  it.each(FILES)("%s uses only placeholder GUIDs", (file) => {
    expect(findHygieneViolations(read(file)).guids).toEqual([]);
  });

  it.each(FILES)("%s uses only example.com addresses", (file) => {
    expect(findHygieneViolations(read(file)).emails).toEqual([]);
  });

  it.each(FILES)("%s uses only +1555 phone numbers", (file) => {
    expect(findHygieneViolations(read(file)).phones).toEqual([]);
  });

  it.each(FILES)("%s carries no Authorization value", (file) => {
    expect(findHygieneViolations(read(file)).authorization).toBe(false);
  });
});

describe("server references", () => {
  it("covers the fixtures, the sources, the scripts, the tests and the documents", () => {
    for (const file of [
      "fixtures/send.accepted.json",
      "src/classify.ts",
      "scripts/record-fixtures.ts",
      "__tests__/classify.test.ts",
      "__tests__/scripts/record-fixtures.test.ts",
      "__tests__/fixtures-hygiene.test.ts",
      "__tests__/helpers/fixtures.ts",
      "README.md",
      "CHANGELOG.md",
      ".changeset/README.md",
      ".github/workflows/ci.yml",
      "package.json",
      "lefthook.yml",
      "LICENSE",
      ".gitignore",
    ]) {
      expect(PUBLIC_FILES).toContain(file);
    }
  });

  it.each(PUBLIC_FILES)(
    "%s cites no source outside this repository",
    (file) => {
      expect(findServerReferences(read(file))).toEqual([]);
    },
  );
});

// The examples are invented, and joined from parts so that this file passes
// its own test.
describe("findServerReferences", () => {
  const namespace = ["Nudge", "Example"].join(".");
  const className = ["Thing", "Contr", "oller"].join("");
  const roleName = ["Example", "Serv", "ice"].join("");
  const sourceFile = (name: string, extension: string) =>
    [name, extension].join(".");

  it("flags a source file with its lines, a namespace, a class named for its role and a path on a machine", () => {
    const file = sourceFile(className, "cs");
    const cited = `${namespace}/Module/${file}`;
    expect(findServerReferences(`${cited}:1-2`)).toEqual([
      `${cited}:1-2`,
      cited,
      className,
    ]);
    expect(findServerReferences(`see ${roleName} for the rule`)).toEqual([
      roleName,
    ]);
    const nested = [namespace, "Inner", "Kind"].join(".");
    expect(findServerReferences(`a ${nested} value`)).toEqual([nested]);
    const home = ["", "Users", "someone"].join("/");
    expect(findServerReferences(`in ${home}/notes`)).toEqual([home]);
    const other = ["", "home", "someone"].join("/");
    expect(findServerReferences(`in ${other}/notes`)).toEqual([other]);
  });

  it.each([
    "cs",
    "fs",
    "vb",
    "java",
    "kt",
    "scala",
    "go",
    "py",
    "rb",
    "php",
    "rs",
    "swift",
    "sql",
  ])("flags a source file that ends in .%s", (extension) => {
    const file = sourceFile("Helper", extension);
    expect(findServerReferences(`in ${file}:12, 14-16 and on`)).toEqual([
      `${file}:12, 14-16 `,
    ]);
    expect(findServerReferences(`src/${file}`)).toEqual([`src/${file}`]);
  });

  it("accepts what only looks like one", () => {
    const text = [
      `new ${["Abort", "Contr", "oller"].join("")}()`,
      "controller.abort()",
      "isServiceTag: true",
      "billing-service:production",
      "fixture-contacts.csv",
      "site.css",
      "index.ts",
      "Nudge. Api keys are secret.",
      "The system. Then more.",
      "nudge.send(input)",
    ].join("\n");
    expect(findServerReferences(text)).toEqual([]);
  });
});

describe("findHygieneViolations", () => {
  it("flags a non-placeholder GUID, an address outside example.com, a non-555 number and an Authorization value", () => {
    const text =
      '{"id":"0A1B2C3D-0000-4000-8000-000000000001","to":"someone@example.org","phone":"+12025550123","Authorization":"x"}';
    expect(findHygieneViolations(text)).toEqual({
      guids: ["0A1B2C3D-0000-4000-8000-000000000001"],
      emails: ["someone@example.org"],
      phones: ["+12025550123"],
      authorization: true,
    });
  });

  it("accepts the placeholders", () => {
    const text = JSON.stringify({
      id: placeholderId(7),
      to: EMAIL,
      phone: PHONE,
      bare: "15550100002",
    });
    expect(findHygieneViolations(text)).toEqual({
      guids: [],
      emails: [],
      phones: [],
      authorization: false,
    });
  });

  it("never reads a placeholder GUID's last group as a phone number", () => {
    expect(findHygieneViolations(placeholderId(7)).phones).toEqual([]);
    expect(findHygieneViolations(placeholderId(999999999999)).phones).toEqual(
      [],
    );
  });
});

describe("fixtures", () => {
  it.each(loadFixtures().map((f): [string, Fixture] => [f.name, f]))(
    "%s has the fixture shape",
    (name, fixture) => {
      const raw = JSON.parse(
        readFileSync(resolve(FIXTURES_DIR, `${name}.json`), "utf8"),
      ) as Record<string, unknown>;
      expect(Object.keys(raw)).toEqual([
        "origin",
        "source",
        "request",
        "response",
      ]);
      expect(["derived", "recorded"]).toContain(fixture.origin);
      expect(fixture.source).toMatch(FIXTURE_SOURCE);
      expect(fixture.source.toLowerCase().startsWith(fixture.origin)).toBe(
        true,
      );
      expect(fixture.source).not.toMatch(LINE_NUMBERS);
      expect(findServerReferences(fixture.source)).toEqual([]);
      expect(METHODS).toContain(fixture.request.method);
      expect(fixture.request.path.length).toBeGreaterThan(0);
      expect(fixture.request.path.startsWith("/")).toBe(false);
      for (const value of Object.values(fixture.request.query ?? {})) {
        expect(typeof value).toBe("string");
      }
      expect(Number.isInteger(fixture.response.status)).toBe(true);
      expect(typeof fixture.response.headers).toBe("object");
      expect(fixture.response.headers).not.toBeNull();
      for (const value of Object.values(fixture.response.headers)) {
        expect(typeof value).toBe("string");
      }
    },
  );

  it("keeps the permanently derived fixtures derived", () => {
    expect(PERMANENTLY_DERIVED).toHaveLength(67);
    expect(new Set(PERMANENTLY_DERIVED).size).toBe(PERMANENTLY_DERIVED.length);
    for (const name of PERMANENTLY_DERIVED) {
      expect(loadFixture(name).origin).toBe("derived");
    }
  });

  it("accounts for every fixture: the recorder plans it, or it is permanently derived", () => {
    const names = loadFixtures().map((fixture) => fixture.name);
    expect([...RECORDABLE, ...PERMANENTLY_DERIVED].sort()).toEqual(names);
    expect(
      RECORDABLE.filter((name) => PERMANENTLY_DERIVED.includes(name)),
    ).toEqual([]);
  });

  it("names every fixture <operation>.<case>.json", () => {
    const fixtures = loadFixtures();
    expect(fixtures).toHaveLength(93);
    for (const fixture of fixtures) {
      expect(fixture.name).toMatch(FIXTURE_NAME);
      expect(fixture.operation).toBe(
        fixture.name.slice(0, fixture.name.lastIndexOf(".")),
      );
    }
  });
});
