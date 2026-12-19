const { createServer } = require("./createServer");
const { parseAllowedOrigins, describeAllowedOriginsProblem } = require("./origins");

const allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
const problem = describeAllowedOriginsProblem(allowedOrigins);
if (problem) {
  console.error(problem);
  process.exit(1);
}
console.log(`Allowed origins: ${[...allowedOrigins.exact].join(", ") || "(none listed exactly)"}`);
for (const suffix of allowedOrigins.wildcards) {
  console.log(`Allowing any single-label https origin ending in ${suffix}`);
}
for (const origin of allowedOrigins.insecure) {
  console.warn(`${origin} is a plain http origin: pages served from it can be altered in transit, which weakens the origin check. Use https outside local development.`);
}

const PORT = process.env.PORT || 8002;
const { server } = createServer({ allowedOrigins });
server.listen(PORT, () => console.log(`Server started at PORT:${PORT}`));
