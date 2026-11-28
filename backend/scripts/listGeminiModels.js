// npm run ai:models — lists the Gemini models your GEMINI_API_KEY can use,
// so you can choose a real, supported value for GEMINI_MODEL.
import config from '../config/env.js';
import { listGenerateContentModels } from '../ai/geminiClient.js';

try {
  const models = await listGenerateContentModels();
  if (models.length === 0) {
    console.log('[BugSnap AI] No models that support generateContent were returned for this key.');
  } else {
    console.log(`[BugSnap AI] ${models.length} model(s) available for generateContent:\n`);
    for (const model of models) console.log(`  ${model.name.padEnd(40)} ${model.displayName || ''}`);
    console.log('\nPut one of these names in backend/.env, for example:  GEMINI_MODEL=<name>');
  }
  if (config.gemini.model) console.log(`\nCurrently configured: GEMINI_MODEL=${config.gemini.model}`);
} catch (error) {
  // error.message never contains the API key.
  console.error(`[BugSnap AI] Could not list models: ${error.kind ? `${error.kind} (${error.message})` : error.message}`);
  if (error.kind === 'not-configured') console.error('Add GEMINI_API_KEY=<your key> to backend/.env first.');
  process.exitCode = 1;
}
