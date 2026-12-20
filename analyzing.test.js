try { process.loadEnvFile(); } catch {}
import { analyze } from './analyzing.js';

async function testRun() {
  const sampleIssue = {
    issueNumber: 42,
    title: "Null pointer exception in user authentication",
    body: "When a user logs in with an expired token, the auth middleware throws a NullPointerException because req.user is undefined.",
    code: "function authMiddleware(req, res, next) { if (req.user.role === 'admin') { next(); } else { res.status(403).send('Forbidden'); } }"
  };

  console.log("Running analysis test for issue #42...");
  const result = await analyze(sampleIssue);
  console.log("Analysis Result:");
  console.log(JSON.stringify(result, null, 2));
}

testRun().catch(err => {
  console.error("Test execution error:", err);
});
