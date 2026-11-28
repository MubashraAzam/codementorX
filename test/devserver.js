// Test-only: real backend + fake AI + fake C++/Java runners, for browser tests.
process.env.MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/cmx_e2e";
process.env.JWT_SECRET = "test-secret";
process.env.PORT = "5055";
process.env.PISTON_URL = "http://127.0.0.1:5601";
process.env.JUDGE0_URL = "http://127.0.0.1:5602";
process.env.CLIENT_URL = "http://localhost:4173";
require("./mockAI");
require("./fakeRunners");
require("../server");
