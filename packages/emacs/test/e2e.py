"""Drives a real Emacs in a hidden terminal: real keys, real mouse presses.
It uses its own server name and an invented workspace, so your Emacs and your notes are never touched."""
import re, os, pty, select, signal, struct, fcntl, termios, subprocess, sys, tempfile, time, shutil, json
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import fixture
PACKAGE = os.path.dirname(HERE)
PART = sys.argv[1] if len(sys.argv) > 1 else 'all'
tmp = os.path.realpath(tempfile.mkdtemp(prefix='aleph-emacs-')); ws = os.path.join(tmp, 'boats'); other = os.path.join(tmp, 'other')
SERVER = f'aleph-e2e-{os.getpid()}'
fixture.make(ws); fixture.make(other)
init = os.path.join(tmp, 'init'); os.makedirs(init)
# Aleph's settings name another workspace than the one opened here.
open(os.path.join(tmp, 'config.json'), 'w').write(json.dumps({'workspaceDir': other, 'recentWorkspaces': [other]}))
open(os.path.join(init, 'early-init.el'), 'w').write(f';; -*- lexical-binding: t; -*-\n(defvar e2e-ready nil) (add-hook (quote window-setup-hook) (lambda () (setq e2e-ready t)) 100)\n(setq aleph-config-file "{tmp}/config.json" server-name "{SERVER}" inhibit-startup-screen t)')
# A plain Emacs with this package alone, or your own settings: ALEPH_EMACS_INIT=~/.emacs.d
own = os.environ.get('ALEPH_EMACS_INIT')
if own:
    shutil.copy(os.path.join(own, 'init.el'), init)
    if os.path.isdir(os.path.join(own, 'elpa')): os.symlink(os.path.realpath(os.path.join(own, 'elpa')), os.path.join(init, 'elpa'))
else:
    open(os.path.join(init, 'init.el'), 'w').write(f""";; -*- lexical-binding: t; -*-
(setq org-startup-folded 'show2levels) (global-auto-revert-mode 1) (menu-bar-mode -1)
(add-to-list 'load-path "{PACKAGE}") (require 'aleph) (aleph-mode 1) (server-start)""")

pid, fd = pty.fork()
if pid == 0:
    os.environ.update(TERM='xterm-256color'); os.execvp('emacs', ['emacs', '-nw', '--init-directory', init])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 45, 130, 0, 0))
tail = []
def screen():
    """The rows of the page as last drawn whole: text written between moves to a new line."""
    import re
    data = b''.join(tail).decode('utf-8', 'replace'); data = data[max(data.rfind('\x1b[2J'), data.rfind('\x1b[H\x1b[J'), 0):]
    data = re.sub(r'\x1b\[(\d+)(;\d+)?[Hd]', '\n', data); data = re.sub(r'\x1b\[[0-9;:?]*[ -/]*[@-~]|\x1b[()].|\x1b.', '', data)
    return data.replace('\r', '\n').split('\n')
def pump(t=0.05):
    end = time.time() + t
    while time.time() < end:
        if select.select([fd], [], [], 0.02)[0]:
            try: tail.append(os.read(fd, 65536))
            except OSError: return
def raw(code):
    p = subprocess.Popen(['emacsclient', '-s', SERVER, '--eval', code], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    end = time.time() + 10
    while p.poll() is None and time.time() < end: pump(0.02)
    if p.poll() is None: p.kill(); return 'TIMEOUT'
    return p.stdout.read().strip()
def ev(code): return raw(f'(with-selected-window (frame-selected-window (car (seq-filter (lambda (f) (frame-parameter f (quote tty))) (frame-list)))) {code})')
def until(code, want='t', t=4):
    end = time.time() + t
    while True:
        got = ev(code)
        if got == want or time.time() > end: return got
        pump(0.05)
def type_(keys): os.write(fd, keys.encode()); pump(0.15)
def press(x, y, hold=0.05, button=0, times=1):
    for _ in range(times):
        os.write(fd, f'\x1b[<{button};{x+1};{y+1}M'.encode()); pump(hold)
        os.write(fd, f'\x1b[<{button};{x+1};{y+1}m'.encode()); pump(0.05)
def at(text, window='(selected-window)', offset=1):
    """Where TEXT is on the screen."""
    code = (f'''(with-selected-window {window} (save-excursion (goto-char (point-min)) (redisplay t)
      (let (found) (while (and (not found) (search-forward "{text}" nil t))
        (let ((p (posn-at-point (+ (match-beginning 0) {offset}))) (e (window-inside-edges)))
          (when p (setq found (list (+ (car e) (car (posn-col-row p t))) (+ (cadr e) (cdr (posn-col-row p t))))))))
        found)))''')
    end = time.time() + 2
    while not (got := ev(code)).startswith('(') and time.time() < end: pump(0.05)
    if not got.startswith('('): raise AssertionError(f'“{text}” is not on the screen: {got}')
    return [int(n) for n in got.strip('()').split()]
SIDE = '(get-buffer-window "*Aleph*")'
TITLE = '(save-excursion (goto-char (point-min)) (org-get-heading t t t t))'
SEEN = '(let ((s "") (p (point-min))) (while (< p (point-max)) (unless (invisible-p p) (setq s (concat s (string (char-after p))))) (setq p (1+ p))) s)'
fails = 0; T0 = time.time()
def check(name, got, want):
    global fails
    ok = want(got) if callable(want) else got == want
    fails += not ok
    print(f'{time.time()-T0:5.1f}s ', end=''); print(('ok    ' if ok else 'FAIL  ') + name + ('' if ok else f'\n        got {got}'))
def step(name, do, code, want='t'):
    global fails
    try: do(); check(name, until(code, want) if not callable(want) else ev(code), want)
    except AssertionError as e: fails += 1; print('FAIL  ' + name + f'\n        {e}')
def home(): ev('(aleph-notebook)'); type_('\x07')   # C-g: the keyboard catches up with the page
def bullet(text): x, y = at(text, offset=0); return x - 2, y
try:
    end = time.time() + 20
    while raw('(bound-and-true-p e2e-ready)') != 't' and time.time() < end: pump(0.1)
    raw('(xterm-mouse-mode 1)'); pump(0.3)
    raw('(with-selected-frame (car (seq-filter (lambda (f) (frame-parameter f (quote tty))) (frame-list))) (xterm-mouse-mode 1))')
    step('a workspace Aleph does not have open is known by its folder, and read-only',
         lambda: ev(f'(find-file "{ws}/home.org")'), f'(and buffer-read-only aleph-view-mode (equal aleph-root "{ws}/"))')
    step('the menu command opens the workspace with its sidebar', lambda: ev(f'(aleph--open "{ws}/")'), f'(and (window-live-p {SIDE}) (equal (buffer-name) "home.org"))')
    if PART in ('all', 'rows'):
        seen = ev(SEEN)
        lines = '''(let ((bad nil) (rows 0)) (dolist (l (split-string %s "\n")) (let ((n (seq-count #'identity (mapcar (lambda (w) (string-search w l)) '("Talking to" "Otto Berg" "People" "Meaning" "Parent row" "Child row" "Lone row" "Errands" "Paint hull" "Tagged parent" "Buy rope" "Last row"))))) (setq rows (+ rows n)) (when (or (> n 1) (and (= n 0) (not (member l '("Notebook" "title: Notebook" "#+title: Notebook" "" "A note under the child."))))) (push l bad)))) (list rows bad (string-search "\n\n" %s)))''' % (SEEN, SEEN)
        check('every row has a line of its own, and no line is empty', ev('(progn (org-fold-show-all) %s)' % lines), '(12 nil nil)')
        check('and with every row folded', ev('(progn (org-cycle-overview) %s)' % lines), '(10 nil nil)')
        check('and at the start', ev('(progn (org-cycle-set-startup-visibility) %s)' % lines), '(12 nil nil)')
        check('what is under a search stays on its page', ev(f'(string-search "Under the search" {SEEN})'), 'nil')
        # What reaches the screen, letter by letter, as the terminal holds it.
        drawn = lambda: screen()
        ev('(progn (aleph-fold-back) (redraw-display))'); pump(0.4); s = drawn()
        check('a search shows its icon, and its tasks done of those found', s, lambda s: any('Errands' in l and '🚀' in l and '1/2' in l for l in s))
        check('a linked row shows its state and tags', s, lambda s: any('Paint hull' in l and '☑' in l and 'errand' in l for l in s))
        check('nothing hidden under a search shows through', s, lambda s: not any('Errands' in l and 'errand ' in l for l in s) and not any('Under the search' in l for l in s))
        ev('(progn (goto-char (point-min)) (search-forward "Tagged parent") (beginning-of-line) (aleph-toggle) (unless (aleph--folded-p (line-end-position)) (aleph-toggle)) (redraw-display))'); pump(0.4)
        check('a folded row does not show the tags under it', drawn(), lambda s: any('Tagged parent' in l and 'errand' not in l for l in s))
        arrow = '''(save-excursion (goto-char (point-min)) (search-forward "Parent row") (beginning-of-line) (seq-some (lambda (o) (overlay-get o (quote display))) (overlays-at (point))))'''
        check('an open row has the open arrow', ev(f'(progn (aleph-fold-back) {arrow})'), '"▼"')
        check('a folded row has the closed one', ev(f'(progn (goto-char (point-min)) (search-forward "Parent row") (beginning-of-line) (aleph-toggle) {arrow})'), '"▶"')
        check('and org-cycle, run by any key, moves it too', ev(f'(progn (aleph-unfold-all) (goto-char (point-min)) (search-forward "Parent row") (beginning-of-line) (setq last-command nil) (org-cycle) {arrow})'), '"▶"')
        ev('(aleph-fold-back)')
        ev(f'(progn (aleph--go (aleph--visit "{ws}/library/2026-01.org")) (org-fold-show-all) (redraw-display))'); pump(0.4)
        check('a value a field names otherwise shows the field’s name for it, on its line', drawn(), lambda s: any(l.rstrip().endswith('skipper [1]') for l in s) and not any('Nina Holt' in l for l in s))
        ev('(progn (goto-char (point-min)) (search-forward "Nina Holt") (beginning-of-line))'); type_('\r'); ev('(redraw-display)'); pump(0.4)
        check('and its own page shows its title', (ev(f'(and (buffer-narrowed-p) (equal {TITLE} "Nina Holt"))'), drawn()), lambda r: r[0] == 't' and any('Nina Holt' in l for l in r[1]) and not any('skipper' in l for l in r[1]))
        home(); ev('(aleph-fold-back)')
        check('no drawer shows', seen, lambda s: 'PROPERTIES' not in s and ':ID:' not in s and 'Parent row' in s)
        for name, hold in (('a quick click', 0.05), ('a slow click', 0.7)):
            pump(0.6); home(); step(f'{name} on a link in a sentence opens its node', lambda: press(*at('Vera Lin'), hold), f'(and (equal {TITLE} "Vera Lin") (buffer-narrowed-p) (not (region-active-p)))')
        home(); step('a click on a placement opens its node', lambda: press(*at('Otto Berg')), f'(equal {TITLE} "Otto Berg")')
        home(); step('⌘-click has an answer', lambda: None, '(and (eq (key-binding [s-mouse-1]) (quote aleph-click-open)) t)')
        home(); step('a click on a search opens its results, a tag that extends its tag included', lambda: press(*at('People')),
                     f'(let ((s {SEEN})) (and (string-search "2 results" s) (string-search "Vera Lin" s) (string-search "Otto Berg" s) (not (string-search "Thrown" s)) t))')
        step('a click on a result opens it', lambda: (pump(0.6), press(*at('Vera Lin'))), f'(equal {TITLE} "Vera Lin")')
        step('q goes back to the results', lambda: type_('q'), '(and (string-prefix-p "People" (buffer-name)) t)')
        step('q again goes back to the Notebook', lambda: type_('q'), '(equal (buffer-name) "home.org")')
        home(); step('a search Emacs cannot run says so', lambda: press(*at('Meaning')), f'(and (string-search "Emacs can\'t run this search" {SEEN}) t)')
        folded = '(save-excursion (goto-char (point-min)) (search-forward "Child row") (and (org-invisible-p (match-beginning 0)) t))'
        home(); ev('(org-cycle-overview)')
        step('a click on a bullet unfolds the row', lambda: press(*bullet('Parent row')), folded, 'nil')
        step('another click folds it', lambda: (pump(0.6), press(*bullet('Parent row'))), folded)
        step('Tab unfolds it', lambda: type_('\t'), folded, 'nil')
        step('a double click on a bullet opens the row as a page', lambda: (pump(0.6), press(*bullet('Parent row'), times=2)), f'(and (buffer-narrowed-p) (equal {TITLE} "Parent row"))')
        home()
        step('Tab on a row with nothing under it says so', lambda: (ev('(progn (org-fold-show-all) (goto-char (point-min)) (search-forward "Lone row") (beginning-of-line))'), type_('\t')),
             '(and (with-current-buffer "*Messages*" (save-excursion (goto-char (point-max)) (search-backward "Nothing is under this row" nil t))) t)')
        step('Enter opens a row as a page', lambda: (ev('(progn (goto-char (point-min)) (search-forward "Parent row") (beginning-of-line))'), type_('\r')), f'(and (buffer-narrowed-p) (equal {TITLE} "Parent row"))')
    if PART in ('all', 'places'):
        for label, code in (('Calendar', f'(let ((s {SEEN})) (and (string-search "5 January 2026" s) (string-search (format-time-string "%B %Y") s) t))'),
                            ('Library', f'(let ((s {SEEN})) (and (string-search "person  (1)" s) (string-search "errand  (2)" s) t))'),
                            ('Tags', '(equal (buffer-name) "tags.org")'), ('Properties', '(equal (buffer-name) "properties.org")'),
                            ('Trash', f'(and (string-search "Thrown away" {SEEN}) t)'), ('Notebook', '(equal (buffer-name) "home.org")'),
                            ('Today', f'(and (string-search "Today note" {SEEN}) (string-prefix-p (format-time-string "%Y-%m-%d") {TITLE}))'),
                            ('Boat trip', f'(equal {TITLE} "Boat trip")'), ('Monday, 5 January', f'(and (string-search "First day note" {SEEN}) t)')):
            step(f'the sidebar opens {label}', lambda: press(*at(label, SIDE)), code)
        step('an image opens from the workspace folder, in the same window', lambda: (ev('(aleph-open-id "aa000000-0000-4000-a000-000000000020")'), type_('\x07'), press(*at('file:assets', offset=6))),
             f'(and (equal buffer-file-name "{ws}/assets/boat.png") (> (buffer-size) 0) (= 2 (length (window-list))))')
        step('and q comes back', lambda: type_('q'), f'(and (string-search "First day note" {SEEN}) t)')
        step('a day in the Calendar opens on a click', lambda: (ev('(aleph-calendar)'), press(*at('5 January'))), f'(and (string-search "First day note" {SEEN}) t)')
        step('and the line Aleph ends a file it saved with is no row’s note there', lambda: None, f'(let ((s {SEEN})) (and (string-search "boat.png" s) (not (string-search "Written by Aleph" s)) (equal "•" (save-excursion (goto-char (point-min)) (search-forward "boat.png") (beginning-of-line) (skip-chars-forward "*") (seq-some (lambda (o) (overlay-get o (quote display))) (overlays-at (1- (point))))))))')
        for key, name in (('s-1', 'calendar'), ('s-2', 'notebook'), ('s-5', 'library'), ('s-6', 'tags'), ('s-7', 'properties'), ('s-8', 'trash'), ('s-!', 'today')):
            check(f'{key} is {name}', ev(f'(eq (key-binding (kbd "{key}")) (quote aleph-{name}))'), 't')
    if PART in ('all', 'saves'):
        home(); press(*at('Vera Lin')); until(f'(equal {TITLE} "Vera Lin")')
        check('a node counts what links to it: a mention and a field', ev('aleph--shown-references'), '2')
        step('References lists them', lambda: ev('(aleph-references)'), f'(let ((s {SEEN})) (and (string-search "about boats" s) (string-search "Boat trip" s) t))')
        ev('(aleph-back)')
        lib = os.path.join(ws, 'library/2026-01.org'); text = open(lib).read()
        tp = os.path.join(ws, 'tags.org'); ttext = open(tp).read(); ev('(progn (aleph-tags) (global-auto-revert-mode -1))'); ev('(aleph-notebook)')
        os.utime(tp, (time.time() + 5,) * 2) or open(tp, 'w').write(ttext + '* newtag\n'); os.utime(tp, (time.time() + 9,) * 2)
        step('a file Aleph just saved opens at its new text, with no question', lambda: (type_('\x07'), ev('(run-at-time 0 nil (function aleph-tags))')), f'(and (equal (buffer-name) "tags.org") (string-search "newtag" {SEEN}) (= 0 (minibuffer-depth)))' .replace('(= 0', '(and (= 0').replace('depth))', 'depth)) t)'))
        open(tp, 'w').write(ttext); ev('(global-auto-revert-mode 1)')
        hp = os.path.join(ws, 'home.org'); htext = open(hp).read(); ev('(aleph-notebook)')
        ev('(progn (org-cycle-overview) (search-forward "Parent row") (beginning-of-line) (aleph-toggle))')
        step('a save from Aleph keeps what you unfolded', lambda: (open(hp, 'w').write(htext.replace('* Lone row', '* New row\n* Lone row')), ev('(revert-buffer nil t t)')),
             '(save-excursion (goto-char (point-min)) (search-forward "New row") (goto-char (point-min)) (search-forward "Child row") (not (org-invisible-p (match-beginning 0))))')
        open(hp, 'w').write(htext); ev('(revert-buffer nil t t)'); ev('(aleph-open-id "aa000000-0000-4000-a000-000000000010")')
        step('a save from Aleph keeps the page you are on', lambda: (open(lib, 'w').write(text.replace('* Vera Lin', '* Added above\n* Vera Lin Santos')), ev('(revert-buffer nil t t)')),
             f'(and (equal {TITLE} "Vera Lin Santos") (buffer-narrowed-p) (not (string-search ":ID:" {SEEN})))')
        open(lib, 'w').write(text)
        home(); step('allowing edits shows the file as it is written', lambda: type_('\x18\x11'), f'(and (not buffer-read-only) (string-search ":PROPERTIES:" {SEEN}) t)')
        step('read-only again hides the drawers', lambda: type_('\x18\x11'), f'(and buffer-read-only (not (string-search ":PROPERTIES:" {SEEN})))')
    if PART in ('all', 'places'):
        step('plain keys work while reading', lambda: (home(), type_('5')), '(and (string-prefix-p "Library" (buffer-name)) t)')
        step('and in the sidebar', lambda: (ev(f'(select-window {SIDE})'), type_('6')), '(equal (buffer-name) "tags.org")')
        check('turned off, a workspace opens as plain Org', ev(f'(progn (aleph-mode -1) (kill-buffer (find-buffer-visiting "{ws}/tags.org")) (with-current-buffer (find-file-noselect "{ws}/tags.org") (prog1 (list aleph-view-mode buffer-read-only (advice-member-p (function aleph--id-open) (quote org-id-open))) (kill-buffer) (aleph-mode 1))))'), '(nil nil nil)')
    check('reading changed no file', ev('(null (seq-filter (lambda (b) (and (buffer-file-name b) (buffer-modified-p b))) (buffer-list)))'), 't')
    log = raw('(with-current-buffer "*Messages*" (buffer-substring-no-properties (point-min) (point-max)))')
    check('no key or click was undefined, and nothing failed', re.sub(r'File mode specification error: \(error \W*Display does not support images\W*\)', '', log), lambda s: 'undefined' not in s and 'rror' not in s)   # a terminal draws no image
finally:
    try: os.kill(pid, signal.SIGKILL); os.waitpid(pid, 0)
    except OSError: pass
    shutil.rmtree(tmp)
    for d in (os.environ.get('TMPDIR', '/tmp'), '/tmp', subprocess.run(['getconf', 'DARWIN_USER_TEMP_DIR'], capture_output=True, text=True).stdout.strip() or '/tmp'):
        s = os.path.join(d, f'emacs{os.getuid()}', SERVER)
        if os.path.exists(s): os.remove(s)
print(f'\n{fails} failed' if fails else '\nall passed'); sys.exit(bool(fails))
