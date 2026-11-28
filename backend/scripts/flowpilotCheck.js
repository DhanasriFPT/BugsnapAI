// npm run flowpilot:check — checks the FlowPilot connection with the settings in backend/.env:
// sign-in of the BugSnap AI account, its permissions, and the target project.
// Prints no email, password or token. Creates nothing in FlowPilot.
import { getStatus } from '../services/flowpilotService.js';
import { closePool } from '../db/pool.js';

try {
  const status = await getStatus();
  console.log(`FlowPilot API: ${status.apiUrl}   web app: ${status.webUrl}   project key: ${status.projectKey}`);
  if (status.status === 'not-configured') {
    console.log(`Not configured. Add to backend/.env: ${status.missingSettings.join(', ')}`);
    process.exitCode = 1;
  } else if (status.status === 'error') {
    console.log(`Problem: ${status.error.message}`);
    process.exitCode = 1;
  } else {
    for (const check of status.checks) console.log(`${check.ok ? '  OK  ' : ' FIX  '} ${check.label}: ${check.message}`);
    if (status.extraPermissions.length > 0) {
      console.log(`  NOTE  The account has more permissions than it needs: ${status.extraPermissions.join(', ')}`);
    }
    console.log(status.connected ? '\nReady: BugSnap AI can create Bugs in FlowPilot.' : '\nNot ready yet: fix the items marked FIX.');
    if (!status.connected) process.exitCode = 1;
  }
} finally {
  await closePool();
}
