# ScottySpeaks Studio operating context

This repository is **ScottySpeaks (SS2)**, Scott's customized OpenWhispr-derived desktop dictation application. On the Mac Studio, `/Users/scott/Projects/ScottySpeaks` is the short Moshi alias for this checkout. Do not declare the Studio migration accepted from builds or automated tests alone: `/Applications/SS2.app` must complete first-launch macOS Microphone and Accessibility permission prompts, record a real spoken phrase, and paste the resulting text into a disposable document. System-audio/call capture is a separate later acceptance step.

> **Removed in 0.3.15 (SS2 is macOS-only and local-first).** The upstream reference below still describes code that no longer exists. Don't recreate it from these notes:
> - Windows/Linux paste and key listeners (`windowsKeyManager.js`, ydotool, nircmd, `resources/*.c`, NSIS);
> - GNOME Wayland (`gnomeShortcut.js`), Vulkan and CUDA;
> - OpenWhispr Cloud: auth, billing, referral, usage, Deepgram/AssemblyAI streaming, `neonAuth`;
> - electron-updater and Google Fonts.
>
> Fresh installs default to local Parakeet (CoreML) and local Qwen3 4B Instruct polish. See `docs/model-reviews/2026-11-09-fable-5.2.md` for which review items were fixed, and where.

# OpenWhispr Technical Reference for AI Assistants

This document provides comprehensive technical details about the OpenWhispr project architecture for AI assistants working on the codebase.

## Project Overview

OpenWhispr is an Electron-based desktop dictation application that uses whisper.cpp for speech-to-text transcription. It supports both local (privacy-focused) and cloud (OpenAI API) processing modes.

## Architecture Overview

### Core Technologies
- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite
- **Desktop Framework**: Electron 36 with context isolation
- **Database**: better-sqlite3 for local transcription history
- **UI Components**: shadcn/ui with Radix primitives
- **Speech Processing**: whisper.cpp + NVIDIA Parakeet (via sherpa-onnx) + OpenAI API
- **Audio Processing**: FFmpeg (bundled via ffmpeg-static)

### Key Architectural Decisions

1. **Dual Window Architecture**:
   - Main Window: Minimal overlay for dictation (draggable, always on top)
   - Control Panel: Full settings interface (normal window)
   - Both use same React codebase with URL-based routing

2. **Process Separation**:
   - Main Process: Electron main, IPC handlers, database operations
   - Renderer Process: React app with context isolation
   - Preload Script: Secure bridge between processes

3. **Audio Pipeline**:
   - MediaRecorder API → Blob → ArrayBuffer → IPC → File → whisper.cpp
   - Automatic cleanup of temporary files after processing

## File Structure and Responsibilities

### Main Process Files

- **main.js**: Application entry point, initializes all managers
- **preload.js**: Exposes safe IPC methods to renderer via window.api

### Native Resources (resources/)

- **windows-key-listener.c**: C source for Windows low-level keyboard hook (Push-to-Talk)
- **globe-listener.swift**: Swift source for macOS Globe/Fn key detection
- **bin/**: Directory for compiled native binaries (whisper-cpp, nircmd, key listeners)

### Helper Modules (src/helpers/)

- **audioManager.js**: Handles audio device management
- **clipboard.js**: Cross-platform clipboard operations
  - macOS: AppleScript-based paste with accessibility permission check
  - Windows: PowerShell SendKeys with nircmd.exe fallback
  - Linux: Native XTest binary + compositor-aware fallbacks (xdotool, wtype, ydotool)
- **database.js**: SQLite operations for transcription history
- **debugLogger.js**: Debug logging system with file output
- **devServerManager.js**: Vite dev server integration
- **dragManager.js**: Window dragging functionality
- **environment.js**: Environment variable and OpenAI API management
- **hotkeyManager.js**: Global hotkey registration and management
  - Handles platform-specific defaults (GLOBE on macOS, backtick on Windows/Linux)
  - Auto-fallback to F8/F9 if default hotkey is unavailable
  - Notifies renderer via IPC when hotkey registration fails
  - Integrates with GnomeShortcutManager for GNOME Wayland support
- **gnomeShortcut.js**: GNOME Wayland global shortcut integration
  - Uses D-Bus service to receive hotkey toggle commands
  - Registers shortcuts via gsettings (visible in GNOME Settings → Keyboard → Shortcuts)
  - Converts Electron hotkey format to GNOME keysym format
  - Only active on Linux + Wayland + GNOME desktop
- **ipcHandlers.js**: Centralized IPC handler registration
- **windowsKeyManager.js**: Windows Push-to-Talk support with native key listener
  - Spawns native `windows-key-listener.exe` binary for low-level keyboard hooks
  - Supports compound hotkeys (e.g., `Ctrl+Shift+F11`, `CommandOrControl+Space`)
  - Emits `key-down` and `key-up` events for push-to-talk functionality
  - Graceful fallback if binary unavailable
- **menuManager.js**: Application menu management
- **tray.js**: System tray icon and menu
- **whisper.js**: Local whisper.cpp integration and model management
- **parakeet.js**: NVIDIA Parakeet model management via sherpa-onnx
- **parakeetServer.js**: sherpa-onnx CLI wrapper for transcription
- **windowConfig.js**: Centralized window configuration
- **windowManager.js**: Window creation and lifecycle management

### React Components (src/components/)

- **App.jsx**: Main dictation interface with recording states
- **ControlPanel.tsx**: Settings, history, model management UI
- **OnboardingFlow.tsx**: 8-step first-time setup wizard
- **SettingsPage.tsx**: Comprehensive settings interface
- **WhisperModelPicker.tsx**: Model selection and download UI
- **ui/**: Reusable UI components (buttons, cards, inputs, etc.)

### React Hooks (src/hooks/)

- **useAudioRecording.js**: MediaRecorder API wrapper with error handling
- **useClipboard.ts**: Clipboard operations hook
- **useDialogs.ts**: Electron dialog integration
- **useHotkey.js**: Hotkey state management
- **useLocalStorage.ts**: Type-safe localStorage wrapper
- **usePermissions.ts**: System permission checks and settings access
  - `openMicPrivacySettings()`: Opens OS microphone privacy settings
  - `openSoundInputSettings()`: Opens OS sound input device settings
  - `openAccessibilitySettings()`: Opens OS accessibility settings (macOS only)
- **useSettings.ts**: Application settings management
- **useWhisper.ts**: Whisper binary availability check

### Services

- **ReasoningService.ts**: AI processing for agent-addressed commands
  - Detects when user addresses their named agent
  - Routes to appropriate AI provider (OpenAI/Anthropic/Gemini)
  - Removes agent name from final output
  - Supports GPT-5, Claude 4.6 (Opus/Sonnet/Haiku), and Gemini 3.1 Pro / 3 Flash models

### whisper.cpp Integration

- **whisper.js**: Native binary wrapper for local transcription
  - Bundled binaries in `resources/bin/whisper-cpp-{platform}-{arch}`
  - Falls back to system installation (`brew install whisper-cpp`)
  - GGML model downloads from HuggingFace
  - Models stored in `~/.cache/openwhispr/whisper-models/`

### NVIDIA Parakeet Integration (via sherpa-onnx)

- **parakeet.js**: Model management for NVIDIA Parakeet ASR models
  - Uses sherpa-onnx runtime for cross-platform ONNX inference
  - Bundled binaries in `resources/bin/sherpa-onnx-{platform}-{arch}`
  - INT8 quantized models for efficient CPU inference
  - Models stored in `~/.cache/openwhispr/parakeet-models/`
  - Server pre-warming on startup when `LOCAL_TRANSCRIPTION_PROVIDER=nvidia` is set
  - Provider preference persisted to `.env` via `saveAllKeysToEnvFile()` on server start/stop

- **Available Models**:
  - `parakeet-tdt-0.6b-v3`: Multilingual (25 languages), ~680MB

- **Download URLs**: Models from sherpa-onnx ASR models release on GitHub

### Build Scripts (scripts/)

- **download-whisper-cpp.js**: Downloads whisper.cpp binaries from GitHub releases
- **download-llama-server.js**: Downloads llama.cpp server for local LLM inference
- **download-nircmd.js**: Downloads nircmd.exe for Windows clipboard operations
- **download-windows-key-listener.js**: Downloads prebuilt Windows key listener binary
- **download-sherpa-onnx.js**: Downloads sherpa-onnx binaries for Parakeet support
- **build-globe-listener.js**: Compiles macOS Globe key listener from Swift source
- **build-windows-key-listener.js**: Compiles Windows key listener (for local development)
- **run-electron.js**: Development script to launch Electron with proper environment
- **lib/download-utils.js**: Shared utilities for downloading and extracting files
  - `fetchLatestRelease(repo, options)`: Fetches latest release from GitHub API
  - `downloadFile(url, dest)`: Downloads file with progress and retry logic
  - `extractZip(zipPath, destDir)`: Cross-platform zip extraction
  - `parseArgs()`: Parses CLI arguments for platform/arch targeting
  - Supports `GITHUB_TOKEN` for authenticated requests (higher rate limits)

## Key Implementation Details

### 1. FFmpeg Integration

FFmpeg is bundled with the app and doesn't require system installation:
```javascript
// FFmpeg is unpacked from ASAR to app.asar.unpacked/node_modules/ffmpeg-static/
```

### 2. Audio Recording Flow

1. User presses hotkey → MediaRecorder starts
2. Audio chunks collected in array
3. User presses hotkey again → Recording stops
4. Blob created from chunks → Converted to ArrayBuffer
5. Sent via IPC
6. Main process writes to temporary file
7. whisper.cpp processes file → Result sent back
8. Temporary file deleted

### 3. Local Whisper Models (GGML format)

Models stored in `~/.cache/openwhispr/whisper-models/`:
- tiny: ~75MB (fastest, lowest quality)
- base: ~142MB (recommended balance)
- small: ~466MB (better quality)
- medium: ~1.5GB (high quality)
- large: ~3GB (best quality)
- turbo: ~1.6GB (fast with good quality)

### 4. Database Schema

```sql
CREATE TABLE transcriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
  original_text TEXT NOT NULL,
  processed_text TEXT,
  is_processed BOOLEAN DEFAULT 0,
  processing_method TEXT DEFAULT 'none',
  agent_name TEXT,
  error TEXT
);
```

### 5. Settings Storage

Settings stored in localStorage with these keys:
- `whisperModel`: Selected Whisper model
- `useLocalWhisper`: Boolean for local vs cloud
- `openaiApiKey`: Encrypted API key
- `anthropicApiKey`: Encrypted API key
- `geminiApiKey`: Encrypted API key
- `language`: Selected language code
- `agentName`: User's custom agent name
- `reasoningModel`: Selected AI model for processing
- `reasoningProvider`: AI provider (openai/anthropic/gemini/local)
- `hotkey`: Custom hotkey configuration
- `hasCompletedOnboarding`: Onboarding completion flag
- `customDictionary`: JSON array of words/phrases for improved transcription accuracy

Environment variables persisted to `.env` (via `saveAllKeysToEnvFile()`):
- `LOCAL_TRANSCRIPTION_PROVIDER`: Transcription engine (`nvidia` for Parakeet)
- `PARAKEET_MODEL`: Selected Parakeet model name (e.g., `parakeet-tdt-0.6b-v3`)

### 6. Language Support

58 languages supported (see src/utils/languages.ts):
- Each language has a two-letter code and label
- "auto" for automatic detection
- Passed to whisper.cpp via -l parameter

### 7. Agent Naming System

- User names their agent during onboarding (step 6/8)
- Name stored in localStorage and database
- ReasoningService detects "Hey [AgentName]" patterns
- AI processes command and removes agent reference from output
- Supports multiple AI providers (all models defined in `src/models/modelRegistryData.json`):
  - **OpenAI** (Responses API):
    - GPT-5.2 (`gpt-5.2`) - Latest flagship reasoning model
    - GPT-5 Mini (`gpt-5-mini`) - Fast and cost-efficient
    - GPT-5 Nano (`gpt-5-nano`) - Ultra-fast, low latency
    - GPT-4.1 Series (`gpt-4.1`, `gpt-4.1-mini`, `gpt-4.1-nano`) - Strong baseline with 1M context
  - **Anthropic** (Via IPC bridge to avoid CORS):
    - Claude Sonnet 5.5 (`claude-sonnet-5-5`) - Balanced performance
    - Claude Haiku 5.5 (`claude-haiku-5-5`) - Fast with near-frontier intelligence
    - Claude Opus 5.5 (`claude-opus-5-5`) - Most capable Claude model
    - Claude Sonnet 4.6, Haiku 4.5, Opus 4.6 stay selectable for existing settings
    - 5.x requests send no `temperature` and turn thinking off (`between_tools` on Sonnet, `disabled` on Haiku, `effort: low` on Opus, which can't disable it); built in `src/helpers/anthropicRequest.js`
  - **Google Gemini** (Direct API integration):
    - Gemini 3.1 Pro (`gemini-3.1-pro-preview`) - Most capable Gemini model
    - Gemini 3.8 Flash (`gemini-3.8-flash`) - Ultra-fast, high-capability next-gen model
    - Gemini 3.5 Flash Lite (`gemini-3.5-flash-lite`) - Lowest latency and cost
    - Gemini 3 Flash (`gemini-3-flash-preview`) and 2.5 Flash Lite (`gemini-2.5-flash-lite`) stay selectable
  - **Local**: GGUF models via llama.cpp (Qwen, Llama, Mistral, GPT-OSS)

### 8. Model Registry Architecture

All AI model definitions are centralized in `src/models/modelRegistryData.json` as the single source of truth:

```json
{
  "cloudProviders": [...],   // OpenAI, Anthropic, Gemini API models
  "localProviders": [...]    // GGUF models with download URLs
}
```

**Key files:**
- `src/models/modelRegistryData.json` - Single source of truth for all models
- `src/models/ModelRegistry.ts` - TypeScript wrapper with helper methods
- `src/config/aiProvidersConfig.ts` - Derives AI_MODES from registry
- `src/utils/languages.ts` - Derives REASONING_PROVIDERS from registry
- `src/helpers/modelManagerBridge.js` - Handles local model downloads

**Local model features:**
- Each model has `hfRepo` for direct HuggingFace download URLs
- `promptTemplate` defines the chat format (ChatML, Llama, Mistral)
- Download URLs constructed as: `{baseUrl}/{hfRepo}/resolve/main/{fileName}`

### 9. API Integrations and Updates

**OpenAI Responses API (September 2025)**:
- Migrated from Chat Completions to new Responses API
- Endpoint: `https://api.openai.com/v1/responses`
- Simplified request format with `input` array instead of `messages`
- New response format with `output` array containing typed items
- Automatic handling of GPT-5 and o-series model requirements
- No temperature parameter for newer models (GPT-5, o-series)

**Anthropic Integration**:
- Routes through IPC handler to avoid CORS issues in renderer process
- Uses main process for API calls with proper error handling
- Model IDs use alias format (e.g., `claude-sonnet-5-5` not date-suffixed versions)

**Gemini Integration**:
- Direct API calls from renderer process
- Increased token limits for Gemini 3.1 Pro (2000 minimum)
- Proper handling of thinking process in responses
- Error handling for MAX_TOKENS finish reason

**API Key Persistence**:
- All API keys now properly persist to `.env` file
- Keys stored in environment variables and reloaded on app start
- Centralized `saveAllKeysToEnvFile()` method ensures consistency

### 10. System Settings Integration

The app can open OS-level settings for microphone permissions, sound input selection, and accessibility:

**IPC Handlers** (in `ipcHandlers.js`):
- `open-microphone-settings`: Opens microphone privacy settings
- `open-sound-input-settings`: Opens sound/audio input device settings
- `open-accessibility-settings`: Opens accessibility privacy settings (macOS only)

**Platform-specific URLs**:
| Platform | Microphone Privacy | Sound Input | Accessibility |
|----------|-------------------|-------------|---------------|
| macOS | `x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone` | `x-apple.systempreferences:com.apple.preference.sound?input` | `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility` |
| Windows | `ms-settings:privacy-microphone` | `ms-settings:sound` | N/A |
| Linux | Manual (no URL scheme) | Manual (e.g., pavucontrol) | N/A |

**UI Component** (`MicPermissionWarning.tsx`):
- Shows platform-appropriate buttons and messages
- Linux only shows "Open Sound Settings" (no separate privacy settings)
- macOS/Windows show both sound and privacy buttons

### 11. Debug Mode

Enable with `--log-level=debug` or `OPENWHISPR_LOG_LEVEL=debug` (can be set in `.env`):
- Logs saved to platform-specific app data directory
- Comprehensive logging of audio pipeline
- FFmpeg path resolution details
- Audio level analysis
- Complete reasoning pipeline debugging with stage-by-stage logging

### 12. Windows Push-to-Talk

Native Windows support for true push-to-talk functionality using low-level keyboard hooks:

**Architecture**:
- `resources/windows-key-listener.c`: Native C program using Windows `SetWindowsHookEx` for keyboard hooks
- `src/helpers/windowsKeyManager.js`: Node.js wrapper that spawns and manages the native binary
- Binary outputs `KEY_DOWN` and `KEY_UP` to stdout when target key is pressed/released

**Compound Hotkey Support**:
- Parses hotkey strings like `CommandOrControl+Shift+F11`
- Maps modifiers: `CommandOrControl`/`Ctrl` → VK_CONTROL, `Alt`/`Option` → VK_MENU, `Shift` → VK_SHIFT
- Verifies all required modifiers are held before emitting key events

**Binary Distribution**:
- Prebuilt binary downloaded from GitHub releases (`windows-key-listener-v*` tags)
- Download script: `scripts/download-windows-key-listener.js`
- CI workflow: `.github/workflows/build-windows-key-listener.yml`
- Fallback to tap mode if binary unavailable

**IPC Events**:
- `windows-key-listener:key-down`: Fired when hotkey pressed (start recording)
- `windows-key-listener:key-up`: Fired when hotkey released (stop recording)

### 13. Custom Dictionary

Improve transcription accuracy for specific words, names, or technical terms:

**How it works**:
- User adds words/phrases through Settings → Custom Dictionary
- Words stored as JSON array in localStorage (`customDictionary` key)
- On transcription, words are joined and passed as `prompt` parameter to Whisper
- Works with both local whisper.cpp and cloud OpenAI Whisper API

**Implementation**:
- `src/hooks/useSettings.ts`: Manages `customDictionary` state
- `src/components/SettingsPage.tsx`: UI for adding/removing dictionary words
- `src/helpers/audioManager.js`: Reads dictionary and adds to transcription options
- `src/helpers/whisperServer.js`: Includes dictionary as `prompt` in API request

**Whisper Prompt Parameter**:
- Whisper uses the prompt as context/hints for transcription
- Words in the prompt are more likely to be recognized correctly
- Useful for: uncommon names, technical jargon, brand names, domain-specific terms

### 14. GNOME Wayland Global Hotkeys

On GNOME Wayland, Electron's `globalShortcut` API doesn't work due to Wayland's security model. OpenWhispr uses native GNOME shortcuts:

**Architecture**:
1. `main.js` enables `GlobalShortcutsPortal` feature flag for Wayland
2. `hotkeyManager.js` detects GNOME + Wayland and initializes `GnomeShortcutManager`
3. `gnomeShortcut.js` creates D-Bus service at `com.openwhispr.App`
4. Shortcuts registered via `gsettings` as custom GNOME keybindings
5. GNOME triggers `dbus-send` command which calls the D-Bus `Toggle()` method

**Key Constants**:
- D-Bus service: `com.openwhispr.App`
- D-Bus path: `/com/openwhispr/App`
- gsettings path: `/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/openwhispr/`

**IPC Integration**:
- `get-hotkey-mode-info`: Returns `{ isUsingGnome: boolean }` to renderer
- UI hides activation mode selector when `isUsingGnome` is true
- Forces tap-to-talk mode (push-to-talk not supported)

**Hotkey Format Conversion**:
- Electron format: `Alt+R`, `CommandOrControl+Shift+Space`
- GNOME format: `<Alt>r`, `<Control><Shift>space`
- Backtick (`) → `grave` in GNOME keysym format

## Development Guidelines

### Internationalization (i18n) — REQUIRED

All user-facing strings **must** use the i18n system. Never hardcode UI text in components.

**Setup**: react-i18next (v15) with i18next (v25). Translation files in `src/locales/{lang}/translation.json`.

**Supported languages**: en, es, fr, de, pt, it, ru, zh-CN, zh-TW

**How to use**:
```tsx
import { useTranslation } from "react-i18next";

const { t } = useTranslation();
// Simple: t("notes.list.title")
// With interpolation: t("notes.upload.using", { model: "Whisper" })
```

**Rules**:
1. Every new UI string must have a translation key in `en/translation.json` and all other language files
2. Use `useTranslation()` hook in components and hooks
3. Keep `{{variable}}` interpolation syntax for dynamic values
4. Do NOT translate: brand names (OpenWhispr, Pro), technical terms (Markdown, Signal ID), format names (MP3, WAV), AI system prompts
5. Group keys by feature area (e.g., `notes.editor.*`, `referral.toasts.*`)

### Adding New Features

1. **New IPC Channel**: Add to both ipcHandlers.js and preload.js
2. **New Setting**: Update useSettings.ts and SettingsPage.tsx
3. **New UI Component**: Follow shadcn/ui patterns in src/components/ui
4. **New Manager**: Create in src/helpers/, initialize in main.js
5. **New UI Strings**: Add translation keys to all 9 language files (see i18n section above)

### Testing Checklist

- [ ] Test both local and cloud processing modes
- [ ] Verify hotkey works globally
- [ ] Check clipboard pasting on all platforms
- [ ] Test with different audio input devices
- [ ] Verify whisper.cpp binary detection
- [ ] Test all Whisper models
- [ ] Check agent naming functionality
- [ ] Test custom dictionary with uncommon words
- [ ] Verify Windows Push-to-Talk with compound hotkeys
- [ ] Test GNOME Wayland hotkeys (if on GNOME + Wayland)
- [ ] Verify activation mode selector is hidden on GNOME Wayland

### Common Issues and Solutions

1. **No Audio Detected**:
   - Check FFmpeg path resolution
   - Verify microphone permissions
   - Check audio levels in debug logs

2. **Transcription Fails**:
   - Ensure whisper.cpp binary is available
   - Check model is downloaded
   - Check temporary file creation
   - Verify FFmpeg is executable

3. **Clipboard Not Working**:
   - macOS: Check accessibility permissions (required for AppleScript paste)
   - Linux: Native `linux-fast-paste` binary (XTest) is tried first, works for X11 and XWayland apps
     - X11: xdotool fallback if native binary unavailable
     - GNOME/KDE Wayland: xdotool (XWayland apps) → ydotool (requires ydotoold daemon)
     - wlroots Wayland (Sway, Hyprland): wtype → xdotool → ydotool
   - Windows: PowerShell SendKeys (built-in) or nircmd.exe (bundled)

4. **Build Issues**:
   - Use `npm run pack` for unsigned builds (CSC_IDENTITY_AUTO_DISCOVERY=false)
   - Signing requires Apple Developer account
   - ASAR unpacking needed for FFmpeg
   - Run `npm run download:whisper-cpp` before packaging (current platform)
   - Use `npm run download:whisper-cpp:all` for multi-platform packaging
   - afterSign.js automatically skips signing when CSC_IDENTITY_AUTO_DISCOVERY=false

5. **Windows Push-to-Talk Binary**:
   - Prebuilt binary downloaded automatically on Windows during build
   - If download fails, push-to-talk falls back to tap mode
   - To compile locally: install Visual Studio Build Tools or MinGW-w64
   - CI workflow (`.github/workflows/build-windows-key-listener.yml`) auto-builds on push to main

### Platform-Specific Notes

**macOS**:
- Requires accessibility permissions for clipboard (auto-paste)
- Requires microphone permission (prompted by system)
- Uses AppleScript for reliable pasting
- Notarization needed for distribution
- Shows in dock with indicator dot when running (LSUIElement: false)
- whisper.cpp bundled for both arm64 and x64
- System settings accessible via `x-apple.systempreferences:` URL scheme

**Windows**:
- No special accessibility permissions needed
- Microphone privacy settings at `ms-settings:privacy-microphone`
- Sound settings at `ms-settings:sound`
- NSIS installer for distribution
- whisper.cpp bundled for x64
- **Push-to-Talk**: Native key listener binary (`windows-key-listener.exe`) enables true push-to-talk
  - Uses Windows Low-Level Keyboard Hook (`WH_KEYBOARD_LL`)
  - Supports compound hotkeys (e.g., `Ctrl+Shift+F11`)
  - Prebuilt binary auto-downloaded from GitHub releases
  - Falls back to tap mode if unavailable

**Linux**:
- Multiple package manager support
- Standard XDG directories
- AppImage for distribution
- whisper.cpp bundled for x64
- No standardized URL scheme for system settings (user must open manually)
- Privacy settings button hidden in UI (not applicable on Linux)
- Recommend `pavucontrol` for audio device management
- **Clipboard paste tools** (at least one required for auto-paste):
  - **X11**: `xdotool` (recommended)
  - **Wayland** (non-GNOME): `wtype` (requires virtual keyboard protocol) or `xdotool` (works via XWayland, recommended for Electron apps)
  - **GNOME Wayland**: `xdotool` for XWayland apps only (native Wayland apps require manual paste)
  - Terminal detection: Auto-detects terminal emulators and uses Ctrl+Shift+V
  - Fallback: Text copied to clipboard with manual paste instructions
- **GNOME Wayland global hotkeys**:
  - Uses native GNOME shortcuts via D-Bus and gsettings (no special permissions needed)
  - Hotkeys visible in GNOME Settings → Keyboard → Shortcuts → Custom
  - Default hotkey: `Alt+R` (backtick not supported)
  - Push-to-talk unavailable (GNOME shortcuts only fire single toggle event)
  - Falls back to X11/globalShortcut if GNOME integration fails
  - `dbus-next` npm package used for D-Bus communication

## Code Style and Conventions

- Use TypeScript for new React components
- Follow existing patterns in helpers/
- Descriptive error messages for users
- Comprehensive debug logging
- Clean up resources (files, listeners)
- Handle edge cases gracefully

## Performance Considerations

- Whisper model size vs speed tradeoff
- Audio blob size limits for IPC (10MB)
- Temporary file cleanup
- Memory usage with large models
- Process timeout protection (5 minutes)

## Security Considerations

- API keys stored in system keychain when possible
- Context isolation enabled
- No remote code execution
- Sanitized file paths
- Limited IPC surface area

## Future Enhancements to Consider

- Streaming transcription support
- Custom wake word detection
- ~~Multi-language UI~~ (implemented — 9 languages via react-i18next)
- Cloud model selection
- Batch transcription
- Export formats beyond clipboard

## ScottySpeaks V2 Additions (July 2026)

### AI Polish Engine (dictation formatting)
- Every dictation ≥8 words runs through a local LLM polish pass: lists, paragraphs, filler removal, self-corrections, spoken commands ("new paragraph"), app-aware tone.
- Default model: `qwen3-4b-instruct-2507-q4_k_m` (2.5GB, non-thinking instruct — Qwen3-8B thinking mode took 20s; this does 0.4–3s). Prewarmed at app start (main.js).
- Prompt: `cleanupPrompt` in `src/locales/*/prompts.json` (synced across locales). Context blocks (style profile `instructions`, frontmost app, learned examples) appended via `src/services/polish/polishContext.ts`.
- Safety: 20s timeout + output validation (length ratio, answered-instead-of-rewrote detection) → falls back to raw transcript. `audioManager.processTranscription` is the orchestrator.
- **Dictation prompt (0.3.15):** `config/prompts.ts` sends `cleanupPrompt` (or `verbatimPrompt`) plus `cleanupInstructions()` appended as "CLEANUP CHOICES". Until 0.3.15 dictation got *only* the six-line choices block, so polish barely edited anything.
- **Guards** (`explainPolishOutput` in audioManager.js, `cleanupViolation` in dictationCleanup.ts) return a reason, which is logged to `logs/ss2.log` (never the text):
  - `rewrote`: under 85% of content words kept, in order.
  - `pronouns`: first/second person changed.
  - `names`: mid-sentence capitals, and sentence-start words that aren't common openers.
  - `numbers`: given digits preserved; spelled numbers may become digits.
  - `negation`: count-based.
  - `kept-word:*`: only meaningful uses when filler removal is on.
  - Measured on 518 real dictations: polish applied 128 → 274, no latency change. Harness method: replay `capture.json` `rawText` through llama-server with the real prompt; keep results out of git.
- **Question marks:** `src/utils/questionPunctuation.js` runs in `paste-text` after spoken-form normalization. A pitch-rise detector was measured on Scott's audio and rejected (about 8 false flips per correct one).
- llama-server MUST run with `--reasoning-format none` (llamaServer.js) and ctx-size clamped ≤16384 (modelManagerBridge) — 128k+ ctx causes Metal "Compute error" on 16GB.

**Polish is now the latency budget.** Measured on Granite 4.0 Micro (what Scott's machine has selected; the code default in `settingsStore.POLISH_MODEL` is still Qwen3-4B-Instruct), for a 10s / 41-word dictation:

| Stage | Time | Share |
|---|---|---|
| Transcribe (Parakeet on ANE) | 74ms | 6% |
| Polish prefill (cache hit) | ~25ms | 2% |
| **Polish generation** | **~780–840ms** | **~80%** |
| Paste | ~140ms | 12% |

- Prefill caching already works — the constant 873-token system prompt costs ~25ms warm vs ~1975ms when forced to miss. Nothing to win there.
- **Speculative decoding was measured and ruled out** (Jul 2026). llama-server supports model-free n-gram drafting via `--spec-type`; across three novel-text runs at temperature 0 with byte-identical outputs: `ngram-simple` +9%/−2%/0% (noise), `ngram-cache` −3%/−9%/−9% (consistently worse), `ngram-map-k` ≈0%. An early +51% for `ngram-cache` was a benchmark artifact — repeating the same prompt let the n-gram cache hold the answer, which never happens with real dictation. Don't re-litigate without a novel-text harness.
- Generation cost scales with output length, so the only real lever left is a faster/smaller polish model or emitting fewer tokens.
- **Edit effort is free; output length is not.** Measured across light/default/heavy editing instructions on the same 172-word dictation, throughput was flat (34.8 / 34.8 / 34.4 tok/s) — a heavier edit that emitted 119 tokens instead of 191 was *37% faster*. A "lighter formatting" control therefore cannot speed anything up; only emitting fewer words can. Rule of thumb: **~30ms per output word** (50w ≈ 1.6s, 200w ≈ 6.3s).
- Parallel chunked polish across llama-server slots was measured and rejected: 1.07x / 1.13x / 1.24x for 2/3/4-way, and chunking breaks self-corrections that span a boundary.

### Editing style: Balanced vs Verbatim
`polishStyle` (localStorage, default `balanced`) selects between two **separate** system prompts, not a modifier on one:
- Appending "keep the filler" to `cleanupPrompt` measured as near-placebo (53% vs 41% filler kept) — the base prompt's removal contract dominates. A standalone `verbatimPrompt` with no removal contract keeps **100%** of filler and word count while still applying punctuation.
- `verbatimPrompt` lives alongside `cleanupPrompt` in `src/locales/*/prompts.json` (English in every locale, like the other AI prompts). Selected in `config/prompts.ts`; agent-addressed commands always use `fullPrompt` regardless of style.

### Polish invention guard (`validatePolishOutput`)
The polish model completes cut-off dictations and answers them. "i think we should probably" came back as a 43-word bulleted document-revision plan; "it looks like the issue is" became contract-enforcement steps.
- Root cause is *not* temperature — the polish path already passes 0.2 (`audioManager.js`). Prompt hardening did **not** fix it (it measured slightly worse). The reliable fix is the deterministic guard.
- Old rule only ran at `inWords >= 12` and allowed `2x + 12`, so short dictations were entirely unguarded: **14/32 sampled short truncations grew by >3 words and the guard caught 0**.
- Now a growth cap applies at every length: `outWords > inWords + max(3, 10% of inWords)` → reject and paste the raw transcript. Caught 14/14 with **0 false positives** across 24 short complete dictations; legitimate cleanup never added more than +2 words in any measured config.

### Transcription on the Neural Engine (CoreML)
Parakeet TDT 0.6B **v3 — the same model as the sherpa-onnx path**, run through CoreML with the encoder pinned to the ANE. Two interchangeable backends now sit behind `ParakeetServerManager`:

| | sherpa-onnx (CPU) | CoreML (ANE) |
|---|---|---|
| Inference, 10.8s audio | 226ms | **74ms** |
| Cold start (warm ANE cache) | ~2.0–2.3s | **~150–220ms** |
| On-disk model | 670MB | **470MB** |
| Transcript | identical | identical |

- `resources/parakeet-coreml/` is a SwiftPM package (depends on [FluidAudio](https://github.com/FluidInference/FluidAudio) 0.17.3) producing a persistent helper binary (and the one-shot `call-diarizer`, below). Protocol on stdin: `[uint32LE metaLen][uint32LE audioLen][meta JSON][float32 16kHz mono]`; replies are JSON lines on stdout. Human logs go to stderr so they can't corrupt the stream.
- `npm run compile:parakeet-coreml` (part of `compile:native`) builds it to `resources/bin/parakeet-coreml-darwin-arm64`. Hash-cached; first build fetches FluidAudio (~45s). **arm64-only** — the ANE doesn't exist on Intel, and the backend auto-falls-back to sherpa-onnx.
- Engine selection: `ParakeetServerManager.getEngine()` prefers CoreML when the binary is present. Override via `setEngine("onnx"|"coreml")`, the `PARAKEET_ENGINE` env var, or a `parakeetEngine` setting passed to `initializeAtStartup`.
- **UI:** Settings → Transcription → NVIDIA Parakeet shows a Compute toggle (Neural Engine / CPU) when the CoreML binary is present, backed by the `get-parakeet-engine-info` / `set-parakeet-engine` IPC pair. Switching stops *both* backends so the next dictation starts clean, and persists `PARAKEET_ENGINE` to the userData `.env`.
- CoreML models auto-download from HuggingFace on first start (~470MB) to `~/.cache/scottyspeaks/parakeet-coreml-models/parakeet-tdt-0.6b-v3`. **First run after install also pays a one-time ~12s ANE model compile**; afterwards cold start is ~150ms.
- **FluidAudio path quirk:** `AsrModels.download(to:)` resolves its cache as `dirname(passedPath)/<repoFolderName>` — the leaf you pass is discarded. `ParakeetCoremlServer.getModelDir()` therefore passes the full final path so the location is predictable.
- int8 encoders must use `.cpuAndNeuralEngine`, never `.all` — CoreML routes quantized ops to MPSGraph under `.all`, which fails its MLIR pass.
- No manual 15s segmentation on this path: FluidAudio windows long audio internally and merges on a 2s overlap, which beats the hard cuts in `parakeetServer.js`.
- **Readiness race:** `transcribe()` (dictation; requests without `wordTimings`) gives CoreML `COREML_READY_BUDGET_MS` (1500ms) to come up. If it doesn't, that one dictation is served by sherpa-onnx while CoreML keeps provisioning in the background. This covers both the first-run 470MB download and the periodic ~14s ANE recompile that macOS triggers when it evicts the e5rt bundle cache — neither ever stalls a dictation.
- `findAvailablePort` used to probe `127.0.0.1`; Node's default `SO_REUSEADDR` let that succeed while a stale process still held `*:port`, so sherpa-onnx would be handed an occupied port and die with EADDRINUSE. It now probes `0.0.0.0` and waits for the probe socket to close.
- `.build/` is gitignored (1.2GB); `Package.resolved` is committed to pin the FluidAudio revision.

**Note:** ANE vs CPU here is a raw-throughput win, *not* a GPU-contention fix. sherpa-onnx runs ONNX on the CPU and never touched Metal, so it was never competing with the llama.cpp polish model. Under sustained Metal load both backends degrade only slightly (CPU 226→362ms, ANE 74→90ms).

### Local call speaker diarization (Nemotron 3)
Local call transcripts are split into speaker paragraphs by NVIDIA Nemotron 3 Diarization (8 speakers) running through FluidAudio's CoreML port. Cloud (OpenRouter) calls are unchanged; Azure diarizes those.

- `resources/parakeet-coreml/Sources/call-diarizer` is a second executable in the same SwiftPM package, built to `resources/bin/call-diarizer-darwin-arm64`. It is **one-shot** (spawned per call by `src/helpers/callDiarizer.js`) so the model is only resident while a call is transcribed. Offline profile over the whole recording group, so speaker numbers hold for the entire take. Writes per-10ms-frame activity probabilities (`float32 [frames × 8]`) to a file and prints one JSON line.
- Model: ~190MB, auto-downloads on first use to `~/.cache/scottyspeaks/nemotron3-diarization-models/`; first run ~25s (download + compile), then ~50ms load. A 22-minute call diarizes in ~2.7s.
- Word timings come from the dictation helper: meta `"timings":true` returns `"words":[[word,start,end],…]`. `ParakeetServerManager.transcribe({ wordTimings: true })` waits for CoreML instead of racing sherpa-onnx, since only CoreML provides timings. **Whisper and the sherpa-onnx engine have no timings, so their call transcripts stay unattributed** (as before).
- Attribution (`src/helpers/meetingDiarization.js`): each word goes to the speaker with the highest *summed probability across its span*. Measured against the cloud transcript of a real 22-minute two-person call: **98.75%** word agreement, vs 98.2% when matching words to thresholded segments (those lag 1–3 words at turn onsets).
- Mic and call audio are still **mixed** before diarizing. The recorder has no echo cancellation, so on speakers the far side bleeds into the mic; treating the mic track as "the user" would duplicate their words. Instead `microphoneSpeaker()` compares per-frame mic vs call-track level for each diarized speaker and keys the one clearly dominant on the mic (≥10dB margin) as `"microphone"`; ambiguous cases (two people on one mic) stay numbered.
- Speaker keys: `microphone`, else `part-<group>:<index>` (numbered by first appearance in the UI). Diarization is best-effort: any failure logs a warning and keeps the unattributed transcript.
- Both systems split a speaker when they switch microphones mid-call (a real acoustic change); rename both to the same name.

**Local vs cloud transcription accuracy** (same call, disagreement with the Azure transcript; real content errors judged in context): Parakeet v3 6.5% (~40 content errors), Whisper large-v3-turbo 5.8% (similar), Parakeet **Ultra** (FluidAudio 0.17.3 `AsrModelVersion.ultra`) 5.7% (~28), Azure ~7. Ultra emits `<unk>` for "&" and once invented a name. CTC vocabulary boosting at its default weight is net-harmful (rewrote "FedEx"→"Codex", "always"→"Railway"). OpenRouter stays the default until a local model closes the gap.

### Call sync
Design and what the user does: `docs/call-sync.md`. Code: `src/helpers/callSync/` (no Electron except `callSyncHandlers.js`), UI in `src/components/meetings/CallSync.tsx` (settings, one call's row) and `src/components/meetings/devices/` (the hub's "Calls by device" page).
- **`sharingRule.js` is the only place that decides whether a call may leave a Mac.** The member asks it before every request that carries content; the hub and phone page ask it before serving. Never copy or bypass it. Anything unclear stays put, so a new state must be added there first. `sharing: "work"` and `"ask"` are answers to a question that no longer exists; they mean "keep" and must never be migrated to anything else.
- **Work Macs** follow the links like any Mac. `setLink` refuses a link from one unless the screen showed the notice (`told: true`), and `setWork` turns its links off when a Mac becomes a work Mac. Calls recorded on one carry `fromWork` and can't go to Echad.
- **`links.js` decides where a call goes** (one direction per link, `sendTo` on a call overrides it). `audience()` is used by both the member and the hub. The hub checks it on every request (`relay.js`) and answers 404 for anything a device isn't meant to get. New devices have no links.
- **`whereCalls.js` is the only source for the hub's "Calls by device" page** (`devices/CallDevices.tsx`: Table, Columns and Map). It names only calls in the hub's own library, and never one its owner took back; held calls are counts. Don't read titles from `heldFiles` for it.
- The hub is a relay: calls in transit are encrypted in `call-sync/held` (`heldFiles.js`) and deleted once every chosen Mac has them. The hub's own library is an ordinary `SyncMember` of its own hub. The ledger in `state.json` holds ids, dates and checksums, never titles or text.
- Sync never deletes or replaces audio on another Mac, and conflicting text is kept in `otherVersions`. `saveKeepingBoth` in `meetingStore.js` is the same rule for the open editor.
- **Give this call to Echad** (`echadFile.js`, `CallEchad.tsx`): one tap, one call, text only, saved by the hub in a chosen folder. Never automatic, never retried, and `sharingRule.js` is asked again as it leaves. Keep the random markers and the "never instructions" notice in the file. `npm run preview:give-call -- <empty folder>` runs it with made-up calls.
- It binds to and answers only `100.64.0.0/10` addresses (`tailnet.js`). Never log call ids with titles, names or text.
- `npm run test:call-sync-ui` runs two Electron copies with made-up data over the real Tailscale address (hidden windows, stand-in keychain). `npm run preview:call-sync -- <empty folder>` serves the phone page with made-up calls. `preview:workspace` with `?sync=hub|work|off` shows the Mac screens; add `&calls=0..200`, `&devices=2..7` and `&theme=dark` for the hub's.

### Screen recording
Screen recordings page (sidebar / ⌘4) → `src/components/screen/ScreenRecordingsView.tsx`, IPC `screenRecordings:*` (`src/helpers/screenRecordingHandlers.js`), manager `src/helpers/screenRecorder.js`, native helper `resources/screen-recorder.swift` → `resources/bin/screen-recorder-<arch>` (`npm run compile:screen-recorder`, part of `compile:native`).
- The helper drives its own `AVAssetWriter` rather than `SCRecordingOutput`, because the latter can't set a bitrate and leaves an unplayable file on a crash. It writes a **fragmented .mov** (`movieFragmentInterval` 5s): memory stays flat over hours, and if the process dies the file still plays up to the last fragment. HEVC, 15 fps, long side ≤1920 px, 1.2 Mbps average; system audio and mic are separate AAC tracks.
- Idle ScreenCaptureKit frames (static screen) carry no image and are skipped, which keeps static sessions tiny.
- On stop, ffmpeg copies the video and `amix`es the audio tracks into one `.mp4` (`finalizeArgs`); on any failure the `.mov` is kept and listed with an "audio tracks not mixed" note. Output folder is `~/Movies/SS2 Screen Recordings/`.
- Guards: refuses to start with <2 GB free, stops itself below 1 GB (checked every 30s), `powerSaveBlocker("prevent-app-suspension")` while recording, `before-quit` finalizes first. If SS2 crashes, the helper sees stdin EOF and finalizes on its own.
- Permission: TCC refusal surfaces as `SCStreamError.userDeclined` → `code: "permission"` → the page shows guidance and opens `Privacy_ScreenCapture`. Running the helper from a terminal fails with that error; TCC belongs to the signed SS2 app, so real tests go through a packed build.

**Quality presets** (`src/helpers/screenQuality.js`, the single source of truth; the helper takes `--fps`, `--max-long-side`, `--bitrate` or `--bits-per-pixel/--min-bitrate/--max-bitrate`):
- "Long session" (default) is the original setting.
- "Demo" records native Retina pixels (capped at HEVC's 8192) at 30 or 60 fps, at 0.05 bits/pixel/frame clamped to 6–40 Mbps, with a keyframe every 2 s.
- The page shows an upper-bound MB/min estimate (`screenRecordings:estimate`). A still screen sends no frames, so demo files are variable frame rate.

**Camera bubble** (`src/helpers/cameraBubble.js`, renderer `src/components/camera/CameraBubble.tsx`, loaded as `index.html?cameraBubble=true`):
- It's a transparent, always-on-top (`screen-saver` level) panel window: circle or rounded square, three sizes, draggable, hover controls. Display recordings capture it like any window; single-window recordings can't include it.
- The bubble records the full, unmirrored camera with MediaRecorder (MP4/H.264 preferred, WebM fallback). It streams 1 s chunks over `cameraBubble:chunk` to `CameraFileWriter`, which writes them in order.
- With the camera on, a take is a folder: `Screen.mp4`, `Screen (no camera).mp4`, `Camera.mp4`, `session.json` (camera start offset, sizes). The clean copy is a second ScreenCaptureKit stream with the bubble window excluded (`--clean-output`, `--exclude-window`, from `getMediaSourceId()`); its failure is a warning only. The camera file carries the mic, so it can be aligned by audio.
- Camera failures and stalls raise `cameraFailed` / `cameraStalled` alerts and never stop the screen. The camera stops with the screen helper, and quit waits for all three files.
- Needs `NSCameraUsageDescription` and `com.apple.security.device.camera` (main and inherit entitlements). The camera is off at every launch. `--use-fake-device-for-media-stream` skips the TCC ask, for tests.

### Overlay v2: destination card (Direction B)
- `App.jsx` shows `components/overlay/DestinationCard.jsx` whenever `overlayStateFor()` (in `overlayState.js`) returns a state. That is listening / transcribing / polishing, or the outcome kinds pasted / clipboard / manual / failed / cancelled. Otherwise it shows the round button.
- `useAudioRecording(toast, { card: true })` supplies `levels` (28 × 100 ms), `targetApp`, `startedAt`, `outcome` and `dismissOutcome`. In card mode, dictation outcomes go to the card, not toasts. `POLISH_UNAVAILABLE` and voice-command results stay toasts.
- **Escape** must be global, because the overlay is a non-focusing panel. `windowManager.setOverlayEscape()` registers it only while a dictation is live, so other apps keep Escape the rest of the time.
- **Outcome lifetimes:** pasted 2.2 s, cancelled 1.8 s, refusals and failures 12 s or until "Got it".
- Tests (`tests/destination-card.test.cjs`) bundle the real component with esbuild and render every state with react-dom/server.

### Recording trust (0.3.13, after the Nov 9 2026 demo failures)
- **Speech detection** (`speechActivity.js`): anything above -40 dBFS is activity; the rolling floor is the 5th percentile capped at -45 dBFS. The old 20th-percentile floor learned speech on talk-heavy calls and auto-stopped one 11 minutes in. `tests/recording-trust.test.cjs` holds synthetic fixtures that the pre-fix detector fails on. Never commit real call audio.
- **Auto-stop** (`meetingRecorder.js`): default 10 min (configs on the old default of 2 migrate once, flag `autoStopDefaultMigrated`). 30 s warning (`status().autoStopWarning`, `meetings:keepRecording`). Held off while a meeting app holds a call power assertion (`meetingActivity.js` parses `pmset -g assertions`: Teams, Zoom, Webex, FaceTime, Slack huddle, browser WebRTC).
- **Window capture**: `screen-recorder.swift` checks the window is on screen and over a display before `SCContentFilter(desktopIndependentWindow:)`, which aborts inside SkyLight otherwise. It emits `window-unavailable` (+ `displayID`) and exits 3; `screenRecorder.js` retries on that display and sets `fellBack`.
- **Never fail silently**: both recorders call `onAlert` for every stop the person didn't request; `recordingAlerts.js` turns that into a notification, a tray ⚠ (`TrayManager.setRecordingAlert`) and a `RecordingAlertBanner` that stays until dismissed. Pass `requestedBy: "user"` to `stop()` from user actions or you'll raise a false alert.
- **Watchdog**: `health` is `verifying` → `ok` once the output file grows, `stalled` after 20 s without growth (alert, recorder keeps running). Video-only screen recordings aren't stall-checked: a static screen writes nothing.

### Exporting a call
- **`src/utils/callTranscript.mjs` decides whether a call can be exported**, for the screens and the main process. Save Markdown, Save a copy, "Give this call to Echad" and the agent handoff all ask `exportBlock()`; a new way out must too. Its reasons are the `meetings.notReady.*` strings.
- A call whose transcript is still to come (recording, transcribing, never transcribed, failed) is refused even if it has notes. Notes go alone only when none is coming: no recording, or no speech found. The file then says "(No transcript…)".

### Stream Deck Pedal
- `src/helpers/pedalManager.js` (@elgato-stream-deck/node). Default: left=tap-toggle, middle=hold-to-talk, right=voice command. Config: `userData/pedal-config.json`, UI in Settings → Hotkeys + onboarding.
- Voice command mode: spoken instruction applied to selected text (Cmd+C capture via `clipboard.captureSelection`) or last dictation; `src/services/polish/voiceCommand.ts`.

### Stable Code Signing (TCC fix)
- `scripts/ensure-signing.js` + `scripts/sign-mac-app.js` (postpack) re-sign the packed app with the self-signed "ScottySpeaks Local Signing" identity so Accessibility/Mic permissions survive rebuilds. Do not regenerate `~/.scottyspeaks-signing/identity.p12`.
- electron-builder has `npmRebuild: false`; `prepack` rebuilds only better-sqlite3 (`electron-rebuild --only better-sqlite3`). node-hid uses its bundled N-API prebuilds (source build breaks on the space in the repo path).

### "Sounds like" aliases (teaching names the recognizer mishears)
The speech model cannot be taught a pronunciation (no fine-tuning; CTC boosting measured harmful), so names it keeps mishearing are fixed at the text level. Each custom-dictionary word may carry aliases (`dictionary_aliases` table, one alias → one word, case-insensitive). `applyDictionaryAliases` in `src/utils/correctionLearner.js` replaces whole-word matches (multi-word allowed, longest first) with the word's exact spelling.
- Applied in the main process: on local transcription results (`transcribe-local-whisper` / `transcribe-local-parakeet`, so polish already sees "Aravo"; short dictations that skip polish are covered too) and again in `paste-text` for the cloud paths. Call-notes transcripts are **not** rewritten (word timings would drift).
- Learned from edits: `extractAliasCorrections` diffs original vs edited text and learns a replaced span only when the replacement is a dictionary word ("a rather" → Aravo). Runs on History edits (`db-update-transcription`) and the Accessibility auto-learn path. Grows a hunk over unchanged neighbours so "six point tombs" → "Six Points Homes" is learned whole.
- Taught: Dictionary → mic icon on a word opens `TeachWordDialog`. It records with an `AudioManager` in `notes` context with `setAliasSubstitution(false)` (sends `skipAliases: true` so the handler returns what the recognizer heard), normalizes each take, and saves mishearings as aliases. Manual "sounds like" entry is on the same dialog.
- An alias is swapped even when meant literally ("bravo"); the UI says so. Tests: `tests/dictionary-aliases.test.cjs`.

### Improvement Loop
- `transcriptions.raw_text` stores the pre-polish transcript. Editing an entry in History (pencil icon) saves a `style_examples` row (raw → preferred) that is injected as few-shot context into future polish prompts (max 4, newest first, 50 kept).
- Style profiles gained `instructions` (free-text AI directives) and `aiPolish: false` (bypass, used by "Raw" profile).

### Voice command: replace-in-place
When a voice command runs with nothing selected, `ClipboardManager.replaceLastPaste()` replaces the app's own previous paste instead of appending a duplicate. It goes through the AX helper (`macos-recording-target`, op `replace`):
- it sets the selection to the `expectedText.length` characters before the caret captured at the start;
- it replaces **only** if `AXSelectedText` equals the expected text exactly;
- on any mismatch it restores the range and refuses, so it can never overwrite text the app didn't produce.

Unlike ordinary paste, replace still requires the exact field and caret (`verifyExactField`).

(The older `macos-fast-paste --select-back`, `MAX_REPLACE_CHARS` and `OSASCRIPT_SELECT_LIMIT` path is gone.)

### Distribution & settings migration
- `npm run share` → `~/Desktop/SS2-<date>.zip` (SS2.app + INSTALL.txt, no user data). Uses `ditto` so code signatures survive the round trip.
- `npm run settings:export` → `~/Desktop/ss2-settings-<date>.tar.gz` (~100KB): Local Storage (prefs), transcriptions.db (history/snippets/style profiles/dictionary/learned examples), pedal-config.json, .env. Requires SS2 to be quit; checkpoints the WAL first. Excludes `~/.cache/scottyspeaks` (9.3GB of models — they re-download).
- `npm run settings:import -- <archive>` → restores it, moving any existing data to `scotty-speaks-backup-<ts>` first.

**Gatekeeper:** the app is signed with a local self-signed identity, not an Apple Developer ID, so on any *other* Mac the recipient must run `xattr -dr com.apple.quarantine /Applications/SS2.app` once after transfer. Documented in the generated INSTALL.txt. Builds are arm64-only (Apple Silicon).

### Shipping updates to other Macs
`npm run publish` (patch bump; `-- minor` / `-- major` / `-- none` also accepted) publishes the zip as a **GitHub Release** on `scottfox95/scottyspeaks`. Since 0.3.15 (`scripts/publish-update.js`, pure helpers in `scripts/lib/release-utils.js`):
- **Preflight refuses** unless the git tree is clean (untracked files count), the signing identity exists, `gh auth status` passes and the version isn't released yet. Then it runs `npm test` and `npm run typecheck`.
- **Version and build:** it commits the bump as `release: SS2 x.y.z`. After pack it checks that the build is signed by the same identity as the installed SS2; a different identity aborts unless `SS2_ALLOW_IDENTITY_CHANGE=1`.
- **Release:** it zips from `dist/` before installing locally, pushes only the `vX.Y.Z` tag (never a branch) and creates the release with `--verify-tag`.
- **Flags:** `--dry-run` runs the preflight and tests and changes nothing. Re-publishing an existing version needs `--replace`.
- **Signing identity:** `scripts/ensure-signing.js` creates a new identity only with `SS2_ALLOW_NEW_IDENTITY=1`, and never during a release (`SS2_RELEASE=1`). A new identity resets Accessibility, Mic and Screen Recording on every Mac.

On any other Mac: double-click `SS2-Update.command` (`scripts/SS2-Update.command`, attached to every release; send it over once). It:
- reads the latest release with curl and JXA (no python3, which is only a Command Line Tools shim on a stock Mac);
- compares versions numerically;
- copies the new app next to the old one and verifies its bundle id, version and signature, and that it's signed by the same identity;
- only then quits SS2 gracefully and swaps, restoring the old app on any failure.

No Node, no repo, and **no shared iCloud/Apple account** is needed.

In-app updates: `src/updater.js` (fetch + designated-requirement pin). electron-updater was removed in 0.3.15.
