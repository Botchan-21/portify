# Clean-room CC0 Win32API stub for RPG Maker VX Ace (RGSS3) on Android (mkxp-z).
# Preloaded via `mkxp.json` -> `"preloadScript": ["win32_wrap.rb"]`.

class Win32API
  def initialize(dll, func, import = [], export = 'V')
    @dll = dll
    @func = func
    @export = export
  end

  def call(*_args)
    case @export.to_s.upcase
    when 'P', 'S'
      ""
    else
      0
    end
  end

  alias Call call
end
