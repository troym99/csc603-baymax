// Sends the user's message to Llama 3.1 8B on Amazon Bedrock.
// On EC2 the credentials come from the instance's IAM role, so no keys are needed.
//
// Two models can sit behind the same setting (BEDROCK_MODEL_ID):
//   - plain Llama:   us.meta.llama3-1-8b-instruct-v1:0        (default, Converse API)
//   - tuned Baymax:  arn:aws:bedrock:...:imported-model/...   (imported model, InvokeModel API)
const {
  BedrockRuntimeClient,
  ConverseCommand,
  InvokeModelCommand,
} = require('@aws-sdk/client-bedrock-runtime');

const REGION = process.env.AWS_REGION || 'us-east-2';
const MODEL_ID = process.env.BEDROCK_MODEL_ID || 'us.meta.llama3-1-8b-instruct-v1:0';
const MAX_TOKENS = Number(process.env.BEDROCK_MAX_TOKENS) || 400;

// Same system prompt used for training and for the blind tests.
const SYSTEM_PROMPT =
  'You are Baymax, a friendly health information assistant. ' +
  'Give general, plain-language information only. You are not a doctor ' +
  'and cannot diagnose. For emergencies or serious symptoms, tell the ' +
  'user to contact a doctor or emergency services.';

const client = new BedrockRuntimeClient({ region: REGION, maxAttempts: 2 });

const isImported = MODEL_ID.includes(':imported-model/');

// An imported model sleeps when idle; the first request wakes it and Bedrock answers
// "not ready" until it has loaded. Retry for about two minutes before giving up.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function withWarmup(call) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      if (err.name !== 'ModelNotReadyException' || attempt >= 6) throw err;
      await sleep(20000);
    }
  }
}

// Earlier turns are sent along so follow-ups make sense ("how much should I take?").
// history = [{ role: 'user' | 'assistant', content }], oldest first, already limited by the caller.
const MAX_HISTORY_CHARS = 1500;
const strip = (text) => text.replace(/<\|[^|>]*\|>/g, '');
const trim = (text) => text.slice(0, MAX_HISTORY_CHARS);

// Imported models take raw text, so the Llama 3.1 chat format is built by hand.
// Special-token look-alikes are stripped from all text so it cannot fake a new turn.
function buildLlamaPrompt(message, history) {
  let prompt = '<|begin_of_text|><|start_header_id|>system<|end_header_id|>\n\n' + SYSTEM_PROMPT + '<|eot_id|>';
  for (const turn of history) {
    prompt += `<|start_header_id|>${turn.role}<|end_header_id|>\n\n${strip(trim(turn.content))}<|eot_id|>`;
  }
  prompt += '<|start_header_id|>user<|end_header_id|>\n\n' + strip(message) + '<|eot_id|>';
  prompt += '<|start_header_id|>assistant<|end_header_id|>\n\n';
  return prompt;
}

async function askPlain(message, history) {
  const turns = [...history.map((t) => ({ role: t.role, content: [{ text: trim(t.content) }] })),
                 { role: 'user', content: [{ text: message }] }];
  const res = await client.send(
    new ConverseCommand({
      modelId: MODEL_ID,
      system: [{ text: SYSTEM_PROMPT }],
      messages: turns,
      inferenceConfig: { maxTokens: MAX_TOKENS, temperature: 0 },
    })
  );
  return res.output?.message?.content?.[0]?.text;
}

async function askImported(message, history) {
  const res = await withWarmup(() =>
    client.send(
      new InvokeModelCommand({
        modelId: MODEL_ID,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify({
          prompt: buildLlamaPrompt(message, history),
          max_gen_len: MAX_TOKENS,
          temperature: 0,
        }),
      })
    )
  );
  return JSON.parse(new TextDecoder().decode(res.body)).generation;
}

async function generateAIResponse(message, history = []) {
  const text = isImported ? await askImported(message, history) : await askPlain(message, history);
  if (!text || !text.trim()) throw new Error('Bedrock returned no text');

  // Same shape the front end already expects.
  return { message: text.trim(), model: isImported ? 'baymax-tuned' : MODEL_ID, status: 'completed' };
}

module.exports = { generateAIResponse };