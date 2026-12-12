-- Run by `rex do -`: lists the panes running Claude Code or, given a block and
-- a text, pastes the text into that pane and presses Enter.
local function method(session_id, block_id, name, args)
  return rex.call("block.method", { session_id = session_id, block_id = block_id, method = name, args = args })
end

local function agents()
  local found = {}
  local sessions = rex.call("session.list") or { sessions = {} }
  for _, session in ipairs(sessions.sessions) do
    local attached = rex.call("session.attach", { session_id = session.session_id })
    local view = attached and attached.view
    for tab, window in ipairs(view and view.windows or {}) do
      for _, layer in ipairs(window.layers or {}) do
        for _, block in ipairs(layer.blocks or {}) do
          if block.creator_name == "com.superlogical.terminal" then
            local status = method(session.session_id, block.block_id, "program_status")
            local process = method(session.session_id, block.block_id, "process")
            local foreground = process and process.foreground
            for _, record in ipairs(status and status.records or {}) do
              -- The last record outlives Claude Code: it counts only while its owner runs.
              if record.effective_app == "claude-code" and record.owner and foreground and record.owner.pid == foreground.pid then
                local title = method(session.session_id, block.block_id, "title")
                found[#found + 1] = {
                  block = block.block_id,
                  session_id = session.session_id,
                  session = session.label,
                  tab = tab,
                  title = (title and title.title ~= "" and title.title) or block.label,
                  cwd = foreground.cwd,
                  state = record.state,
                }
                break
              end
            end
          end
        end
      end
    end
  end
  return found
end

local function paste_enabled(session_id, block_id)
  local modes = method(session_id, block_id, "modes")
  for _, mode in ipairs(modes and modes.modes or {}) do
    if mode.name == "bracketed_paste" then return mode.set end
  end
  return false
end

local list = agents()
if not rex.args.block then return { agents = list } end

for _, agent in ipairs(list) do
  if agent.block == rex.args.block then
    -- Enter would answer the question Claude Code is asking.
    if agent.state == "blocked" then return { error = "blocked" } end
    -- Without it, every newline would submit a piece of the text.
    if not paste_enabled(agent.session_id, agent.block) then return { error = "paste" } end
    method(agent.session_id, agent.block, "write", { data = "\27[200~" .. rex.args.text .. "\27[201~" })
    method(agent.session_id, agent.block, "write", { data = "\r" })
    return { sent = true }
  end
end
return { error = "gone" }
