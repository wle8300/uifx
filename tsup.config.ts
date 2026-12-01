import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["cjs", "esm"],
  dts: true,
  clean: true,
  outDir: "build",
  target: "es2020",
  outExtension({ format }) {
    return {
      js: format === "esm" ? ".mjs" : ".js",
    };
  },
  footer({ format }) {
    if (format === "cjs") {
      return {
        js: `if (typeof module !== "undefined" && module.exports && module.exports.default) {
  const UIfxExport = module.exports.default;
  UIfxExport.default = UIfxExport;
  UIfxExport.UIfx = UIfxExport;
  Object.defineProperty(UIfxExport, "__esModule", { value: true });
  module.exports = UIfxExport;
}`,
      };
    }
    return {};
  },
});
