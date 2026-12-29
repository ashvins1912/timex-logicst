import { settings } from "./packages/db/src/cloud/settings.js";
const proxy = settings().deployment === "proxy";
const backend = process.env.TIMEX_API_ORIGIN;
if (
  proxy &&
  (!backend ||
    !/^https:\/\/[a-z0-9.-]+$/.test(backend) ||
    new URL(backend).origin !== backend ||
    [
      process.env.VERCEL_URL,
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
      process.env.VERCEL_BRANCH_URL,
    ].includes(new URL(backend).hostname))
) {
  throw new Error(
    "Set TIMEX_API_ORIGIN to a separate HTTPS backend origin without a trailing slash.",
  );
}

export const config = {
  framework: null,
  buildCommand: "npm run build",
  outputDirectory: "timex-vercel-output",
  rewrites: [
    { source: "/track", destination: "/customer-track.html" },
    ...(proxy
      ? [
          { source: "/api/:path*", destination: backend + "/api/:path*" },
          { source: "/healthz", destination: backend + "/healthz" },
        ]
      : [
          {
            source: "/api/:path((?!render$|index$).*)",
            destination: "/api/index?__route=:path",
          },
          { source: "/healthz", destination: "/api/index?__route=healthz" },
        ]),
  ],
  functions: {
    "api/index.js": {
      includeFiles: "{apps/api/**,packages/db/src/**,packages/shared/src/**,config/timex.properties.json}",
      maxDuration: 60,
    },
    "api/render.py": {
      includeFiles: "{packages/pdf/print_pdf.py,apps/api/public/assets/timex-logo.jpg}",
      maxDuration: 30,
    },
  },
  headers: [
    {
      source: "/:asset((?:app|chunk)-[A-Z0-9]+\\.js)",
      headers: [
        { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
      ],
    },
    {
      source: "/(.*)",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Strict-Transport-Security", value: "max-age=31536000" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "no-referrer" },
        {
          key: "Content-Security-Policy",
          value:
            "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        },

        { key: "x-vercel-enable-rewrite-caching", value: "0" },
      ],
    },
  ],
};

