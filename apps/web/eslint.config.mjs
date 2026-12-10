/**
 * ESLint flat config for the platform web app.
 *
 * `next lint` was removed in Next 16, so the app lints with the ESLint CLI directly (see the
 * `lint` script in `package.json`). The config is Next's own (`eslint-config-next`), which brings
 * the TypeScript, React, import and Next rules as one flat-config array; nothing is replaced by a
 * typecheck or disabled wholesale.
 *
 * A rule that is wrong for this codebase is turned off at the line or file that needs it, with a
 * comment saying why. A file-wide disable is not a way to make this gate green.
 */
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

export default [
  // Build output and generated files are not source.
  {
    ignores: [".next/**", ".open-next/**", ".wrangler/**", "next-env.d.ts", "tsconfig.tsbuildinfo"],
  },
  ...nextCoreWebVitals,
  {
    // The live-site frame mirrors the iframe's own document. That document is an external system:
    // a cross-document navigation is only observable after it happened, so the held frame and the
    // "Updated" flag are updated in the effect that notices the move. The rule is right in general
    // and wrong for this component. (Kept here rather than inline: the file is another session's
    // in-flight work, and a commit of it would carry changes this change does not own.)
    files: ["src/components/site-frame.tsx"],
    rules: {
      "react-hooks/set-state-in-effect": "off",
    },
  },
];
