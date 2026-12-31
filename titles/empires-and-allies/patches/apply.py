"""Build-time overlay for 2065a43. Fail the build if a patch anchor drifts."""

from pathlib import Path


def replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Expected exactly one {old!r}")
    return text.replace(old, new)


def section(text, start, end, new=""):
    left = text.index(start)
    right = text.index(end, left)
    return text[:left] + new + text[right:]


def patch_server(text):
    text = section(text, "if __name__ == '__main__':", "from save_engine import",
                   "from adapter import flask_app as arcade\n")
    text = replace(text, "get_all_sessions,", "get_saves,")
    text = section(text, "sess = Session()", "MIN_ADMIN_ID =", """
app = Flask(__name__, root_path=str(base_path()))
set_crash_log(False)

""")
    text = section(text, '@app.route("/")', 'def get_allies_friend(', """
@app.route("/home.html")
@app.route("/ruffle.html")
def play():
    saves = get_saves()
    bridge = arcade.page_data(get_avatar_pic(), get_allies_friend(saves), get_allies_id(saves))
    return render_template(request.path[1:], time=datetime.now().timestamp(), bridge=bridge)


""")
    text = replace(text, 'return [ally["info"] for ally', 'return [copy.deepcopy(ally["info"]) for ally')
    text = section(text, '@app.route("/nodebug.html")', 'def get_sessions_info(')
    text = section(text, '@app.route("/gazillionaire"', '@app.route("/127.0.0.1record_stats.php"')
    text = section(text, '@app.route("/releases.html")', 'def get_avatar_pic(')
    text = section(text, 'def get_motd(', '@app.route("/img/')
    text = section(text, '@app.route("/language_editor")', 'def enc_hook(')
    text = replace(text, '    print(resp_msg.bodies)', '    arcade.bind_request(resp_msg, allies)')
    text = replace(text, '    req = remoting.Response(emsg)', '''    for response in resps:
        if isinstance(response, dict) and "userId" in response:
            response["userId"] = get_zid()
    req = remoting.Response(emsg)''')
    return text[:text.index("_original_init = MsgSpecSerializer")] + """
if settings.compression:
    compress.init_app(app)
arcade.install(app, socketio, enc_hook, decode_objects)
"""


def patch_page(text, ruffle):
    # Retain upstream's player, FlashVars and AMF0 fetch shim verbatim.
    head = text[:text.index("<!-- JS -->")]
    game = text[text.index('<div id="game_object"'):text.index("<!-- Loading game div")]
    if ruffle:
        for marker in ("rteFixAmf0(", "window.location.origin", "'app_url=' + H"):
            if marker not in game:
                raise ValueError(f"Missing Ruffle hook {marker}")
        game = replace(game, "splashScreen: false,", 'splashScreen: false,\n\t\t\t\t\t\t\t\t\t\t\t\t\t\tunmuteOverlay: "hidden",')
        game = replace(
            game,
            'console.info("Ruffle successfully loaded the file");',
            'console.info("Ruffle successfully loaded the file");\n\t\t\t\t\t\t\t\t\t\t\t\t\t\twindow.__faNotifyReady && window.__faNotifyReady();',
        )
        game = replace(
            game,
            'console.error(`Ruffle failed to load the file: ${e}`);',
            'console.error(`Ruffle failed to load the file: ${e}`);\n\t\t\t\t\t\t\t\t\t\t\t\t\t\twindow.__faNotifyReady && window.__faNotifyReady();',
        )
        head += (
            '<script src="js/ruffle/ruffle.js"></script>\n'
            '<script>(function(){'
            'if(window.parent===window)return;'
            r'var m=location.hostname.match(/^[^.]+\.play\.(.+)$/);'
            'if(!m)return;'
            'var hub=location.protocol+"//"+m[1]+(location.port?":"+location.port:"");'
            'var sent=false;'
            'window.__faNotifyReady=function(){'
            'if(sent)return;sent=true;'
            'try{window.parent.postMessage({type:"fa:ready",slug:"empires-and-allies"},hub);}catch(e){}'
            '};'
            '})();</script>'
        )
    return head + """
    <script src="js/empires.js"></script>
    <script>
        function getUserInfo() { return {{ bridge.getUserInfo | tojson }}; }
        function getFriendData() { return {{ bridge.getFriendData | tojson }}; }
        function getAppFriendIds() { return {{ bridge.getAppFriendIds | tojson }}; }
        function onGameLoaded() {}
    </script>
</head>
<body style="margin:0;background:#333399">
<main style="width:1000px;margin:auto">
""" + game + """
</main>
</body>
</html>
"""


def apply(root):
    def edit(name, transform):
        path = root / name
        result = transform(path.read_text(encoding="utf-8"))
        if path.suffix == ".py":
            compile(result, name, "exec")
        path.write_text(result, encoding="utf-8")

    edit("init_settings.py", lambda text: replace(text, "caching = True", "caching = False"))
    edit("save_engine.py", lambda text: section(
        text, "def get_all_sessions(", "def validate_save(",
        "from adapter.flask_app import get_saves, store_session\n\n",
    ))
    edit("game_settings.py", lambda text: replace(
        replace(text, "import libscrc", "from adapter.flask_app import zid"),
        "return libscrc.iso(session.sid.encode()) // 2048", "return zid()",
    ))
    # The energy table ends at 66. Match state_machine.do_state_rewards for levels 67–85.
    cap_lookup = """[e['-cap'] for e in game_settings['settings']['energycaps']['energycap'] if e['-level'] == level["-num"]]"""
    edit("quest_engine.py", lambda text: replace(text, cap_lookup, cap_lookup + " or [46]"))
    edit("empires-server.py", patch_server)
    (root / "empires-server.py").rename(root / "empires_server.py")
    for page in ("home", "ruffle"):
        edit(f"templates/{page}.html", lambda text: patch_page(text, page == "ruffle"))


if __name__ == "__main__":
    apply(Path.cwd())
