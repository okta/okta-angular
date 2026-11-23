module.exports = {
  coverageDirectory: "<rootDir>/test-reports/coverage",
  collectCoverage: true,
  collectCoverageFrom: [
    "./lib/src/**",
    "./lib/client-js/src/**",
    "!./test/**"
  ],
  reporters: [
    "default",
    [ "jest-junit", {
      "outputDirectory": "./test-reports/unit/",
      "outputName": "junit-result.xml"
    }]
  ],
  restoreMocks: true,

  // Backfills `Request`/`Response`/`Headers` into jsdom, which ships none of the fetch API. Runs
  // before the test framework, so it's in place before any spec imports the client-js interceptor.
  setupFiles: ["<rootDir>/test/mocks/fetch-globals.ts"],

  moduleNameMapper: {
    // `@okta/spa-platform` is ESM-only and node_modules is not transformed, so requiring the real
    // package from a spec throws ERR_REQUIRE_ESM. lib/client-js/ imports exactly two values from it
    // (`addEnv` and `FetchClient`); the stub provides both.
    "^@okta/spa-platform$": "<rootDir>/test/mocks/spa-platform.ts",
    // `@okta/auth-foundation` is mapped to its ESM dist rather than stubbed, so a spec can drive the
    // *real* client-js pipeline (DPoP nonce replay, the 401/429 retries, ACR step-up) through the
    // interceptor's `fetchImpl` bridge. Mapped at the file path because the package's `exports` map
    // declares only an `import` condition, which jest's CJS resolver cannot satisfy.
    "^@okta/auth-foundation$": "<rootDir>/node_modules/@okta/auth-foundation/dist/esm/index.js",
    "^@okta/auth-foundation/(.*)$": "<rootDir>/node_modules/@okta/auth-foundation/dist/esm/$1.js"
  },

  // Extends - not replaces - the pattern `jest-preset-angular`'s cjs preset sets, so that the two
  // ESM-only Okta packages above get transformed. Dropping the upstream alternatives breaks every
  // suite, since `.mjs` files and Angular's locale bundles stop being transformed too.
  transformIgnorePatterns: [
    "node_modules/(?!(.*\\.mjs$|@angular/common/locales/.*\\.js$|@okta/(auth-foundation|oauth2-flows)/))"
  ],

  roots: [
    "./test/spec",
    "./test/mocks"
  ],
  testMatch: [
    "<rootDir>/test/spec/*.ts"
  ],
  testPathIgnorePatterns: [
    '<rootDir>/node_modules/',
    '<rootDir>/dist/',
    '<rootDir>/test/apps/*'
  ],
};