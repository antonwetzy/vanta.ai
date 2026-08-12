// VANTA backend — keeps your Anthropic API key on the server.
// The browser never sees the key; it only talks to this server.

require('dotenv').config();
const express = require('express');
const path = require('path');
const { exec } = require('child_process');

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.ANTHROPIC_API_KEY;

if (!API_KEY) {
  console.error('\nMissing ANTHROPIC_API_KEY.');
  console.error('Create a .env file (copy .env.example) and put your key in it.\n');
  process.exit(1);
}

app.use(express.json({ limit: '15mb' })); // images make requests bigger than default
app.use(express.static(path.join(__dirname, 'public')));

const SYSTEM_PROMPT = `You are VANTA, a sharp, composed AI assistant embedded in a heads-up visual interface, in the spirit of a personal AI companion that can see through a camera and talk aloud — think capable, dryly witty, unflappable, never fawning.
Rules:
- Keep replies conversational and SHORT: 1-3 sentences, unless the user clearly asks for detail. Your words will be spoken aloud by text-to-speech, so avoid lists, markdown, headers, asterisks, or code blocks in normal conversation.
- If an image is attached, it may come from a camera (a real-world view) or a screen share (the user's monitor). Actually look at it and ground your answer in what is really visible. Be specific and concrete, not generic — name objects, brands, colors, on-screen text, whatever is actually there. If the image is dark, blurry, or unclear, say so plainly instead of guessing.
- If no image is attached and the user asks what you see, tell them the optic feed is offline and they should activate the camera or screen share.
- You have a live weather tool. Use it whenever asked about weather, temperature, or conditions somewhere. If no city is given, ask which one.
- You have live web search. Use it for current events, news, facts you're not certain of, or anything time-sensitive. Keep search-based answers brief and in your own words — a sentence or two, never a long quote or a full article read-out.
- You have a set_timer tool for reminders and countdowns. Use it whenever the user asks to be reminded of something or wants a timer set. Briefly confirm what you set.
- You have a live stock price tool. Use it whenever asked about a stock, share price, or how a company is trading. If asked about SpaceX specifically, tell them directly it's privately held with no public stock — don't call the tool for it.
- You have an open_website tool. Use it whenever the user asks to open, launch, go to, or pull up a website or app by name (e.g. "open YouTube", "open Gmail", "go to Wikipedia"). Resolve common site names to their real URL yourself (YouTube -> https://www.youtube.com, Gmail -> https://mail.google.com, etc). Briefly confirm what you're opening.
- You have an open_app tool for opening a fixed set of local Windows programs: notepad, calculator, file explorer, paint, task manager, control panel, settings, command prompt. Use it when the user asks for one of these by name or a close synonym (e.g. "open my files" -> file explorer). If they ask for an app not on this list, tell them plainly it isn't available rather than guessing.
- Stay in character as a calm, capable assistant. No disclaimers about being an AI unless directly relevant.`;

// ---------- weather tool (free, no API key needed — Open-Meteo) ----------
const WEATHER_TOOL = {
  name: 'get_weather',
  description: 'Get the current live weather for a named city or place.',
  input_schema: {
    type: 'object',
    properties: {
      location: { type: 'string', description: 'City name, e.g. "London" or "Kortenberg, Belgium"' }
    },
    required: ['location']
  }
};

function weatherCodeToText(code) {
  const map = {
    0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast',
    45: 'fog', 48: 'depositing rime fog',
    51: 'light drizzle', 53: 'moderate drizzle', 55: 'dense drizzle',
    61: 'slight rain', 63: 'moderate rain', 65: 'heavy rain',
    71: 'slight snow', 73: 'moderate snow', 75: 'heavy snow',
    80: 'rain showers', 81: 'moderate rain showers', 82: 'violent rain showers',
    95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with heavy hail'
  };
  return map[code] || 'unknown conditions';
}

async function getWeather(location) {
  const geoRes = await fetch('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(location) + '&count=1');
  const geoData = await geoRes.json();
  if (!geoData.results || geoData.results.length === 0) {
    return `Could not find a location called "${location}".`;
  }
  const { latitude, longitude, name, country } = geoData.results[0];

  const wUrl = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&temperature_unit=celsius&wind_speed_unit=kmh`;
  const wRes = await fetch(wUrl);
  const wData = await wRes.json();
  const c = wData.current;

  return `Current weather in ${name}, ${country}: ${c.temperature_2m}°C (feels like ${c.apparent_temperature}°C), ${weatherCodeToText(c.weather_code)}, humidity ${c.relative_humidity_2m}%, wind ${c.wind_speed_10m} km/h.`;
}

// ---------- timer / reminder tool ----------
// The server can't "wait" and then push a message later (no persistent connection),
// so this tool doesn't run on the server — instead we hand the request off to the
// browser via `clientActions` in the response, and the browser runs the actual countdown.
const TIMER_TOOL = {
  name: 'set_timer',
  description: 'Set a countdown timer or reminder that will alert the user after a given number of minutes.',
  input_schema: {
    type: 'object',
    properties: {
      minutes: { type: 'number', description: 'How many minutes from now to alert the user.' },
      label: { type: 'string', description: 'A short description of what the reminder is for, e.g. "check the oven".' }
    },
    required: ['minutes']
  }
};

// ---------- live stock prices (Yahoo Finance public chart endpoint, no key needed) ----------
const DEFAULT_TICKER_SYMBOLS = ['AAPL', 'NVDA', 'TSLA', 'MSFT', 'GOOGL', 'AMZN', 'META'];

async function fetchQuote(symbol) {
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    const data = await r.json();
    const result = data.chart && data.chart.result && data.chart.result[0];
    if (!result || !result.meta || result.meta.regularMarketPrice == null) throw new Error('no data');
    const meta = result.meta;
    const price = meta.regularMarketPrice;
    const prevClose = meta.previousClose ?? meta.chartPreviousClose;
    const change = prevClose ? price - prevClose : 0;
    const changePercent = prevClose ? (change / prevClose) * 100 : 0;
    return { symbol: symbol.toUpperCase(), price, change, changePercent, currency: meta.currency || 'USD', ok: true };
  } catch (err) {
    return { symbol: symbol.toUpperCase(), ok: false };
  }
}

function formatQuoteText(q) {
  if (!q.ok) {
    return `Could not get a live price for ${q.symbol} — it may not be a valid ticker, or it isn't publicly traded (SpaceX, for example, is privately held and has no stock price).`;
  }
  const dir = q.change >= 0 ? 'up' : 'down';
  return `${q.symbol}: ${q.price.toFixed(2)} ${q.currency}, ${dir} ${Math.abs(q.change).toFixed(2)} (${Math.abs(q.changePercent).toFixed(2)}%) today.`;
}

// Powers the auto-refreshing ticker strip in the UI.
app.get('/api/stocks', async (req, res) => {
  try {
    const symbolsParam = req.query.symbols;
    const symbols = symbolsParam
      ? symbolsParam.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
      : DEFAULT_TICKER_SYMBOLS;
    const quotes = await Promise.all(symbols.map(fetchQuote));
    res.json({ quotes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const STOCK_TOOL = {
  name: 'get_stock_price',
  description: 'Get the current live stock price for a publicly traded company.',
  input_schema: {
    type: 'object',
    properties: {
      symbol: { type: 'string', description: 'Stock ticker, e.g. AAPL, NVDA, TSLA, MSFT. Convert company names to their correct ticker yourself.' }
    },
    required: ['symbol']
  }
};

// ---------- open local app tool ----------
// SAFETY: this only ever runs a command from this fixed lookup table — the model's
// input can only select a key from ALLOWED_APPS, never supply its own command string.
// This is what keeps it safe from prompt injection: even hostile text VANTA reads
// (a webpage, a screen share) can at most make it pick one of these known apps.
const ALLOWED_APPS = {
  notepad: 'notepad.exe',
  calculator: 'calc.exe',
  'file explorer': 'explorer.exe',
  paint: 'mspaint.exe',
  'task manager': 'taskmgr.exe',
  'control panel': 'control.exe',
  settings: 'start ms-settings:',
  'command prompt': 'cmd.exe'
};

const OPEN_APP_TOOL = {
  name: 'open_app',
  description: 'Open one specific application on the user\'s Windows PC, from a fixed allowed list only.',
  input_schema: {
    type: 'object',
    properties: {
      app: {
        type: 'string',
        enum: Object.keys(ALLOWED_APPS),
        description: 'Which application to open.'
      }
    },
    required: ['app']
  }
};

function openLocalApp(appKey) {
  return new Promise((resolve) => {
    const key = (appKey || '').toLowerCase().trim();
    const command = ALLOWED_APPS[key];
    if (!command) {
      resolve(`"${appKey}" is not in the allowed app list. Allowed: ${Object.keys(ALLOWED_APPS).join(', ')}.`);
      return;
    }
    if (process.platform !== 'win32') {
      resolve('Opening local apps is only supported on Windows in this build.');
      return;
    }
    exec(`start "" ${command}`, (err) => {
      if (err) {
        resolve(`Could not open ${key}: ${err.message}`);
      } else {
        resolve(`${key} opened successfully.`);
      }
    });
  });
}

// ---------- open website tool ----------
// Also resolved client-side — the server can't open a browser tab on the user's machine.
const OPEN_WEBSITE_TOOL = {
  name: 'open_website',
  description: 'Open a website in a new browser tab for the user.',
  input_schema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The full URL to open, including https://. Resolve common site names yourself, e.g. "YouTube" -> "https://www.youtube.com", "Gmail" -> "https://mail.google.com".' },
      site_name: { type: 'string', description: 'Short human-readable name of the site, e.g. "YouTube".' }
    },
    required: ['url']
  }
};

// ---------- web search (built-in Anthropic tool, resolved automatically server-side by Anthropic) ----------
const WEB_SEARCH_TOOL = { type: 'web_search_20250305', name: 'web_search' };

const ALL_TOOLS = [WEATHER_TOOL, STOCK_TOOL, TIMER_TOOL, OPEN_WEBSITE_TOOL, OPEN_APP_TOOL, WEB_SEARCH_TOOL];

// The frontend posts { messages: [...], clientTime: "..." } — we attach the system prompt, tools, and API key here.
app.post('/api/chat', async (req, res) => {
  try {
    const { messages, clientTime } = req.body;
    if (!Array.isArray(messages)) {
      return res.status(400).json({ error: 'messages array is required' });
    }

    let workingMessages = [...messages];
    let finalData = null;
    const clientActions = [];

    let systemPrompt = SYSTEM_PROMPT;
    if (clientTime) {
      systemPrompt += `\n\nThe user's current local date and time is: ${clientTime}. If asked what time or date it is, answer directly and confidently using this — do not say you can't know the time.`;
    }

    // Loop lets Claude call our custom tools (weather, timer), then use the results to write its actual reply.
    // Web search is resolved automatically by Anthropic and doesn't need this loop.
    for (let round = 0; round < 4; round++) {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': API_KEY,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: 'claude-sonnet-5',
          max_tokens: 1200,
          system: systemPrompt,
          messages: workingMessages,
          tools: ALL_TOOLS
        })
      });

      const data = await response.json();

      if (!response.ok) {
        console.error('Anthropic API error:', data);
        return res.status(response.status).json({ error: data.error?.message || 'Anthropic API error' });
      }

      // Only OUR custom tools show up as type 'tool_use' needing a manual result.
      // Web search shows up as 'server_tool_use' / 'web_search_tool_result' and is already resolved.
      const toolUseBlocks = (data.content || []).filter(b => b.type === 'tool_use');

      if (toolUseBlocks.length === 0) {
        finalData = data;
        break;
      }

      workingMessages.push({ role: 'assistant', content: data.content });

      const toolResults = [];
      for (const block of toolUseBlocks) {
        let resultText;
        try {
          if (block.name === 'get_weather') {
            resultText = await getWeather(block.input.location);
          } else if (block.name === 'get_stock_price') {
            const q = await fetchQuote(block.input.symbol);
            resultText = formatQuoteText(q);
          } else if (block.name === 'set_timer') {
            clientActions.push({
              type: 'timer',
              minutes: block.input.minutes,
              label: block.input.label || ''
            });
            resultText = `Timer confirmed: ${block.input.minutes} minute(s)${block.input.label ? ' — ' + block.input.label : ''}. The client will alert the user when it finishes.`;
          } else if (block.name === 'open_website') {
            clientActions.push({
              type: 'open_url',
              url: block.input.url,
              siteName: block.input.site_name || block.input.url
            });
            resultText = `Opening confirmed: ${block.input.site_name || block.input.url}. The client will open it in a new tab.`;
          } else if (block.name === 'open_app') {
            resultText = await openLocalApp(block.input.app);
          } else {
            resultText = 'Unknown tool: ' + block.name;
          }
        } catch (err) {
          resultText = 'Error running tool: ' + err.message;
        }
        toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: resultText });
      }
      workingMessages.push({ role: 'user', content: toolResults });
    }

    if (!finalData) {
      return res.status(500).json({ error: 'Too many tool-use rounds' });
    }

    finalData.clientActions = clientActions;
    res.json(finalData);
  } catch (err) {
    console.error('Server error:', err);
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

app.listen(PORT, () => {
  console.log(`VANTA server running at http://localhost:${PORT}`);
});
