import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const read = (path: string) => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
const parserIntegrity = "sha512-4CrD1SdKVx3bWOXG6Mh5YI9s/NTEgMq4T+O0T4wj2JqGhxbi8BAPc8BJYDVrVOqXBbWGX7YMO3f3ldOSscdCew==";
const sourceMapIntegrity = "sha512-KGj/8Y43x35aZVDtt+J4mK1hoLGHULMYfSkODJNQjNDC3oW1PqPoxMwo0pLUsWM/UEGzON/NxeHywEfNXNP3Vw==";
const parserPaths = ["node_modules/postcss-selector-parser"];
const historicalParserOverrides = {
  "tailwindcss@3.4.19": { "postcss-selector-parser": "7.1.8" },
  "postcss-nested@6.2.0": { "postcss-selector-parser": "7.1.8" },
};

// Keep the isolated consumer fixture on its original tooling majors with the patched parser. Only the application
// root has the separately reviewed modern lint-tooling dependency repair.
const modernRootOverrides = {
  ...historicalParserOverrides,
  "eslint@10.14.0": { minimatch: "11.0.10" },
  "@eslint/config-array@0.23.5": { minimatch: "11.0.10" },
  "@typescript-eslint/typescript-estree@8.74.0": { minimatch: "11.0.10" },
  "pptxgenjs@4.0.1": { "image-size": "2.2.0" },
};

describe.each([
  { prefix: "", overrides: modernRootOverrides, eslintVersion: "10.14.0" },
  { prefix: "scripts/dependency-review/consumer-fixture/", overrides: historicalParserOverrides, eslintVersion: "9.39.5" },
])("official dependency repair: $prefix", ({ prefix, overrides, eslintVersion }) => {
  const manifest = read(prefix + "package.json");
  const lock = read(prefix + "package-lock.json");
  it("pins unchanged Tailwind and the exact context-specific reviewed tooling overrides", () => {
    expect(manifest.devDependencies.tailwindcss).toBe("3.4.19");
    expect(lock.packages[""].devDependencies.tailwindcss).toBe("3.4.19");
    expect(lock.packages["node_modules/tailwindcss"].version).toBe("3.4.19");
    expect(lock.packages["node_modules/postcss-nested"].version).toBe("6.2.0");
    expect(manifest.overrides).toEqual(overrides);
    expect(manifest.devDependencies.eslint).toBe(eslintVersion);
    expect(lock.packages[""].devDependencies.eslint).toBe(eslintVersion);
    expect(lock.packages["node_modules/eslint"].version).toBe(eslintVersion);
    if (prefix) expect(manifest.name).toBe("aqlan-braces-consumer-review");
  });
  it("contains exactly one official hoisted patched parser, only the two reviewed consumers", () => {
    const copies = Object.keys(lock.packages).filter(path => path.endsWith("/postcss-selector-parser"));
    expect(copies.sort()).toEqual(parserPaths);
    const consumers = Object.entries(lock.packages as Record<string, {dependencies?: Record<string,string>;optionalDependencies?:Record<string,string>;peerDependencies?:Record<string,string>}>)
      .filter(([, entry]) => Object.hasOwn({...entry.dependencies,...entry.optionalDependencies,...entry.peerDependencies},"postcss-selector-parser"))
      .map(([name])=>name).sort();
    expect(consumers).toEqual(["node_modules/postcss-nested","node_modules/tailwindcss"]);
    expect(manifest.dependencies?.["postcss-selector-parser"]).toBeUndefined();
    expect(manifest.devDependencies["postcss-selector-parser"]).toBeUndefined();
    if(!prefix){
      const req=createRequire(import.meta.url);
      const parser=req.resolve("postcss-selector-parser/package.json");
      for(const consumer of ["postcss-nested","tailwindcss"]){
        const consumerRequire=createRequire(req.resolve(consumer+"/package.json"));
        expect(consumerRequire.resolve("postcss-selector-parser/package.json")).toBe(parser);
      }
      expect(JSON.parse(readFileSync(parser,"utf8")).version).toBe("7.1.8");
    }
    for (const path of copies) {
      expect(lock.packages[path]).toEqual({
        version: "7.1.8",
        resolved: "https://registry.npmjs.org/postcss-selector-parser/-/postcss-selector-parser-7.1.8.tgz",
        integrity: parserIntegrity,
        dev: true,
        license: "MIT",
        dependencies: { "util-deprecate": "^1.0.2" },
        engines: { node: ">=4" },
      });
    }
  });
  it("patches the original source-map package without adding a new direct dependency", () => {
    const copies = Object.keys(lock.packages).filter(path => path.endsWith("/source-map-js"));
    expect(copies).toEqual(["node_modules/source-map-js"]);
    expect(lock.packages[copies[0]]).toEqual({
      version: "1.2.2",
      resolved: "https://registry.npmjs.org/source-map-js/-/source-map-js-1.2.2.tgz",
      integrity: sourceMapIntegrity,
      ...(prefix ? { dev: true } : {}),
      license: "BSD-3-Clause",
      engines: { node: ">=0.10.0" },
    });
    expect(manifest.dependencies?.["source-map-js"]).toBeUndefined();
    expect(manifest.devDependencies["source-map-js"]).toBeUndefined();
  });
  it("preserves the existing local braces artifact disposition", () => {
    expect(manifest.devDependencies.braces).toBe(prefix ? "file:braces-local-candidate.tgz" : "file:vendor/braces-3.0.3-local.tgz");
    expect(lock.packages["node_modules/braces"].version).toBe("3.0.3");
    expect(lock.packages["node_modules/braces"].dev).toBe(true);
    expect(manifest.overrides).not.toHaveProperty("braces");
  });
});


it("pins official Vite 8.2.6 + patched Rolldown and both existing semver major lines without runtime widening",()=>{
 const manifest=read("package.json"),lock=read("package-lock.json");
 expect(manifest.devDependencies.vite).toBe("8.2.6");
 expect(manifest.dependencies.vite).toBeUndefined();
 expect(lock.packages["node_modules/vite"]).toMatchObject({version:"8.2.6",dev:true,integrity:"sha512-+4YoQBpUCk8NeFrUV/sgmJA/5RFoj+IFkDazfvidLg/wrP8h1ujnCfg9+IS8TLPaP4O5BDPJehyi9mDSrrzezQ=="});
 expect(lock.packages["node_modules/rolldown"]).toMatchObject({version:"1.2.19",dev:true});
 const semvers=Object.entries(lock.packages as Record<string,{version:string;integrity:string}>).filter(([name])=>name.endsWith("/semver"));
 expect(semvers.map(([name])=>name).sort()).toEqual(["node_modules/@babel/core/node_modules/semver","node_modules/@babel/helper-compilation-targets/node_modules/semver","node_modules/semver"]);
 for(const [name,pkg] of semvers){
  const v6=name.includes("/@babel/");
  expect(pkg.version).toBe(v6?"6.3.2":"7.8.6");
  expect(pkg.integrity).toBe(v6?"sha512-GYrCADwpu6yV5OAvchkQ27Z5wwMxWAEMg5NNWjyHh/5DboFFqbdbvYNIvZouQpxXyeMPoTOh0vdPYKlf0ZswdQ==":"sha512-9lpSSU4Mly3mrtruwLs1eLK6+gzbzqeBFwRNjIjE+9LuDpWdYctrQlQ3ej1Ilgi7gknpsTRnPoLP8DpCHqHIJw==");
 }
});
