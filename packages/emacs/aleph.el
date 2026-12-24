;;; aleph.el --- Read an Aleph workspace the way Aleph shows it  -*- lexical-binding: t; -*-

;; Copyright (C) 2026 Miguel Tavares
;; SPDX-License-Identifier: GPL-3.0-or-later

;; Author: Miguel Tavares
;; URL: https://github.com/macedotavares/aleph
;; Version: 0.1.0
;; Package-Requires: ((emacs "29.1"))
;; Keywords: outlines, hypermedia, text

;;; Commentary:

;; An Aleph workspace is a folder of Org files.  Emacs opens them as they are;
;; this file adds what Aleph shows around them: the sections, a day for each
;; date, the Library by tag, what each saved search finds, and the nodes that
;; link to the one you read.  Aleph itself need not be installed.
;;
;; Turn it on with (require 'aleph) and (aleph-mode 1), then run
;; `aleph-choose-workspace' or open any workspace's home.org.
;;
;; It never writes to a workspace: the files open read-only, and what it adds
;; (hidden drawers, bullets, counts, whole pages) is drawn in Emacs alone.
;; The README beside this file lists the keys.

;;; Code:

(require 'cl-lib)
(require 'org)
(require 'org-element)
(require 'org-id)
(require 'subr-x)

;;;; Workspaces

(defgroup aleph nil
  "Read Aleph's workspaces."
  :group 'org)

(defcustom aleph-config-file
  (pcase system-type
    ('darwin "~/Library/Application Support/Aleph/config.json")
    ('windows-nt (expand-file-name "Aleph/config.json" (or (getenv "APPDATA") "~")))
    (_ (expand-file-name "Aleph/config.json" (or (getenv "XDG_CONFIG_HOME") "~/.config"))))
  "Aleph's settings, which name the workspace it has open.
Without Aleph there is no such file, and the workspaces opened here are used."
  :type 'file)

(defcustom aleph-known-file (locate-user-emacs-file "aleph-workspaces.eld")
  "Where the workspaces opened here are remembered."
  :type 'file)

(defvar-local aleph-root nil "The workspace folder this buffer shows a part of.")
(defvar aleph-view-mode)
(defvar aleph--last-root nil "The workspace looked at last.")

(defun aleph--dir (dir) (file-name-as-directory (expand-file-name dir)))

(defun aleph--workspace-dir-p (dir)
  "Whether DIR is a workspace: it holds home.org and Aleph's .aleph folder."
  (and (file-exists-p (expand-file-name "home.org" dir))
       (file-directory-p (expand-file-name ".aleph" dir))))

(defun aleph--root-of (file)
  "The workspace folder FILE sits in, whatever workspace Aleph has open."
  (when-let* ((dir (and file (locate-dominating-file file #'aleph--workspace-dir-p))))
    (aleph--dir dir)))

(defun aleph--known ()
  (ignore-errors (with-temp-buffer (insert-file-contents aleph-known-file)
                                   (read (current-buffer)))))

(defun aleph--remember (root)
  (setq aleph--last-root root)
  (let ((known (aleph--known)))
    (unless (member root known)
      (with-temp-file aleph-known-file (prin1 (cons root known) (current-buffer))))))

(defun aleph-workspaces ()
  "The workspace folders: the one Aleph has open first, then those opened here."
  (let ((config (ignore-errors
                  (with-temp-buffer
                    (insert-file-contents aleph-config-file)
                    (json-parse-buffer :object-type 'alist :array-type 'list :null-object nil)))))
    (seq-filter #'aleph--workspace-dir-p
                (delete-dups
                 (mapcar #'aleph--dir
                         (delq nil `(,(alist-get 'workspaceDir config)
                                     ,@(alist-get 'recentWorkspaces config)
                                     ,@(aleph--known))))))))

(defun aleph--root ()
  "The workspace to act on: this buffer's, the last one, or Aleph's."
  (or aleph-root
      (and aleph--last-root (aleph--workspace-dir-p aleph--last-root) aleph--last-root)
      (car (aleph-workspaces))
      (user-error "No Aleph workspace found.  Open its folder with M-x aleph-choose-workspace")))

(defun aleph--name (root) (file-name-nondirectory (directory-file-name root)))

;;;; Reading the files

(cl-defstruct aleph-row
  id title level tags todo file up kids props links ref label)

(defvar aleph--cache (make-hash-table :test 'equal) "FILE to (STAMP . ROWS), its file row first.")
(defvar aleph--unread nil "The files the last read could not get, most often still in the cloud.")

(defconst aleph--link "\\[\\[\\(?:id\\|ref\\):\\([^]]+\\)\\]\\(?:\\[\\(.*?\\)\\]\\)?\\]")
(defconst aleph--heading
  "^\\(\\*+\\) \\(?:\\(TODO\\|DONE\\)\\(?: \\|$\\)\\)?\\(.*?\\)\\(?:[ \t]+\\(:[[:alnum:]_@#%:]+:\\)\\)?[ \t]*$")

(defun aleph--read (file)
  "Insert FILE here; nil when it can't be read.
A file a cloud folder took off the disk can time out in Emacs, so
`cat' tries next."
  (condition-case nil
      (progn (insert-file-contents file) t)
    (file-error
     (erase-buffer)
     (let ((coding-system-for-read 'utf-8))
       (eq 0 (ignore-errors (call-process "cat" nil '(t nil) nil (expand-file-name file))))))))

(defun aleph--parse (file)
  "FILE's rows, in order: a row for the file, then one for each heading."
  (goto-char (point-min))
  (let* ((top (make-aleph-row :level 0 :file file)) (path (list top)) (rows (list top)) (row top))
    (while (not (eobp))
      (let ((next (save-excursion (forward-line 1) (if (re-search-forward "^\\*+ " nil 'move)
                                                       (line-beginning-position) (point-max)))))
        (when (looking-at aleph--heading)
          (let ((level (length (match-string 1))) (title (match-string-no-properties 3)))
            (while (>= (aleph-row-level (car path)) level) (pop path))
            (setq row (make-aleph-row :level level :title title :todo (match-string-no-properties 2)
                                      :tags (and (match-string 4) (split-string (match-string-no-properties 4) ":" t))
                                      :file file :up (car path)))
            (push row (aleph-row-kids (car path)))
            (push row path) (push row rows)
            (when (string-match (concat "\\`" aleph--link "\\'") title)
              (setf (aleph-row-ref row) (match-string 1 title)
                    (aleph-row-label row) (match-string 2 title)))))
        (let ((from (point)) (end next) (inside nil))
          (when (re-search-forward "^[ \t]*:PROPERTIES:[ \t]*$" next t)
            (setq inside (line-beginning-position) end (or (re-search-forward "^[ \t]*:END:[ \t]*$" next t) next))
            (goto-char inside)
            (while (re-search-forward "^[ \t]*:\\([A-Z_]+\\):[ \t]*\\(.*?\\)[ \t]*$" end t)
              (push (cons (match-string-no-properties 1) (match-string-no-properties 2)) (aleph-row-props row)))
            (setf (aleph-row-id row) (alist-get "ID" (aleph-row-props row) nil nil #'equal)))
          (dolist (part (if inside (list (cons from inside) (cons end next)) (list (cons from next))))
            (goto-char (car part))
            (while (re-search-forward aleph--link (cdr part) t)
              (push (match-string-no-properties 1) (aleph-row-links row)))))
        (goto-char next)))
    (goto-char (point-min))
    (setf (aleph-row-title top) (if (re-search-forward "^#\\+title: *\\(.*\\)" nil t) (match-string 1)
                                  (file-name-base file)))
    (setq rows (nreverse rows))
    (dolist (r rows) (setf (aleph-row-kids r) (nreverse (aleph-row-kids r))))
    ;; An id a placement holds would be its node's: a place is never the node.
    (dolist (r rows) (when (aleph-row-id r) (setf (aleph-row-ref r) nil)))
    rows))

(defun aleph--files (root)
  "The workspace's org files, the Trash last."
  (let ((trash (expand-file-name ".aleph/trash.org" root)))
    (append (directory-files-recursively
             root "\\`[^.#].*\\.org\\'" nil
             (lambda (dir) (not (string-prefix-p "." (file-name-nondirectory dir)))))
            (and (file-exists-p trash) (list trash)))))

(defun aleph--rows (&optional root)
  "Every row of the workspace ROOT, reading only the files that changed."
  (setq aleph--unread nil)
  (cl-loop
   for file in (aleph--files (or root (aleph--root)))
   for attrs = (file-attributes file)
   for stamp = (list (file-attribute-modification-time attrs) (file-attribute-size attrs))
   for held = (gethash file aleph--cache)
   unless (equal (car held) stamp)
   do (with-temp-buffer
        (if (aleph--read file)
            (setq held (puthash file (cons stamp (aleph--parse file)) aleph--cache))
          (push file aleph--unread)))
   append (cdr held)))

(defun aleph--index (rows)
  "ID to row, for ROWS."
  (let ((index (make-hash-table :test 'equal :size (length rows))))
    (dolist (r rows index)
      (when (and (aleph-row-id r) (not (gethash (aleph-row-id r) index)))
        (puthash (aleph-row-id r) r index)))))

(defun aleph--prop (row key) (alist-get key (aleph-row-props row) nil nil #'equal))
(defun aleph--kind (row) (aleph--prop row "KIND"))
(defun aleph--in-p (row place)
  "Whether ROW's file is PLACE, a path in the workspace: `library/', `tags.org'."
  (string-match-p (concat "/" (regexp-quote place) (if (string-suffix-p "/" place) "[^/]+" "") "\\'")
                  (aleph-row-file row)))
(defun aleph--trashed-p (row) (aleph--in-p row ".aleph/trash.org"))
(defun aleph--day-p (row) (and (= (aleph-row-level row) 1) (aleph--in-p row "calendar/")))

(defun aleph--plain (text)
  "TEXT as read: each link as its label, and nothing that would end a link."
  (let ((text (replace-regexp-in-string "\\[\\[\\([^]]*\\)\\]\\(?:\\[\\(.*?\\)\\]\\)?\\]"
                                        (lambda (m) (or (match-string 2 m) (match-string 1 m))) (or text "") t t)))
    (string-trim (replace-regexp-in-string "[][]" (lambda (m) (if (equal m "[") "(" ")")) text))))

(defun aleph--day-title (row)
  "A day as Aleph names it: Friday, 18 December 2026."
  (if (string-match "\\`\\([0-9]+\\)-\\([0-9]+\\)-\\([0-9]+\\)" (aleph-row-title row))
      (let ((system-time-locale "C") (n (lambda (i) (string-to-number (match-string i (aleph-row-title row))))))
        (string-replace "  " " " (format-time-string "%A, %e %B %Y" (encode-time 0 0 12 (funcall n 3) (funcall n 2) (funcall n 1)))))
    (aleph-row-title row)))

(defun aleph--label (row)
  (let ((label (if (aleph--day-p row) (aleph--day-title row) (aleph--plain (aleph-row-title row)))))
    (if (string-empty-p label) "(empty)" label)))

(defun aleph--fields (row)
  "ROW's fields, each (DEFINITION-ID NAME . VALUE-ROWS)."
  (cl-loop for box in (aleph-row-kids row)
           when (equal (aleph--kind box) "properties")
           append (mapcar (lambda (f) `(,(aleph-row-ref f) ,(aleph--plain (aleph-row-title f)) . ,(aleph-row-kids f)))
                          (aleph-row-kids box))))

;;;; Searches

(define-error 'aleph-cannot "Emacs can't run this search")

(defun aleph--fold (text)
  "TEXT without case or accents, as Aleph compares values."
  (downcase (replace-regexp-in-string "[\u0300-\u036f]" "" (string-glyph-decompose (string-trim (or text ""))))))

(defun aleph--id-time (id)
  "When the node ID was made, which a UUIDv7 holds; nil for another id."
  (when (string-match-p "\\`[0-9a-f]\\{8\\}-[0-9a-f]\\{4\\}-7" id)
    (time-convert (cons (string-to-number (concat (substring id 0 8) (substring id 9 13)) 16) 1000) 'list)))

(defun aleph--row-time (row field)
  "When ROW was `created' or `edited', the FIELD a search names, or nil."
  (let* ((made (aleph--prop row "CREATED"))
         (stamp (pcase field
                  ("created" made)
                  ("edited" (or (aleph--prop row "UPDATED") made))
                  (_ (signal 'aleph-cannot (list "the time a task was done"))))))
    (if stamp (ignore-errors (org-time-string-to-time stamp))
      (and (aleph-row-id row) (aleph--id-time (aleph-row-id row))))))

(defun aleph--carriers-of (tags rows)
  "TAGS and every tag that extends one of them."
  (let ((found (copy-sequence tags)) (grew t))
    (while grew
      (setq grew nil)
      (dolist (r rows)
        (when-let* ((base (and (aleph--in-p r "tags.org") (= (aleph-row-level r) 1) (aleph--prop r "EXTENDS")))
                    ((not (member (aleph-row-title r) found)))
                    ((seq-intersection (split-string base "[, ]+" t) found)))
          (push (aleph-row-title r) found) (setq grew t))))
    found))

(defun aleph--parts-of (target rows index)
  "The ids of the nodes that are part of TARGET, through any number of links."
  (let ((found nil) (frontier (list target)))
    (while frontier
      (let ((at (pop frontier)))
        (dolist (r rows)
          (when (and (aleph-row-id r) (not (member (aleph-row-id r) found)) (not (aleph--trashed-p r))
                     (cl-some (lambda (f)
                                (and-let* ((def (gethash (car f) index))
                                           ((aleph--prop def "PART_OF")))
                                  (cl-some (lambda (v) (equal (aleph-row-ref v) at)) (cddr f))))
                              (aleph--fields r)))
            (push (aleph-row-id r) found) (push (aleph-row-id r) frontier)))))
    found))

(defun aleph--value-matches (value want here index)
  "Whether the row VALUE of a field is WANT, a value a search names."
  (let-alist want
    (cond
     ((member .refBlockId '("this" "this-parent"))
      (let ((node (if (equal .refBlockId "this") here (and here (aleph-row-up here)))))
        (and node (aleph-row-id node) (equal (aleph-row-ref value) (aleph-row-id node)))))
     ((and .dateConstant (not (equal .dateConstant "today")))
      (signal 'aleph-cannot (list (format "the date “%s”" .dateConstant))))
     (.dateConstant
      (let ((held (if-let* ((day (and (aleph-row-ref value) (gethash (aleph-row-ref value) index))))
                      (aleph-row-title day) (aleph-row-title value))))
        (string-match-p (regexp-quote (format-time-string "%Y-%m-%d")) held)))
     (.refBlockId (equal (aleph-row-ref value) .refBlockId))
     (t (equal (aleph--fold (aleph--plain (aleph-row-title value))) (aleph--fold .raw))))))

(defun aleph--test (clause here rows index)
  "A function of a row, for the search CLAUSE of a search node under HERE."
  (let-alist clause
    (pcase .kind
      ((or "all" "any")
       (let ((tests (mapcar (lambda (c) (aleph--test c here rows index)) .children)))
         (if (equal .kind "all")
             (lambda (r) (cl-every (lambda (test) (funcall test r)) tests))
           (lambda (r) (cl-some (lambda (test) (funcall test r)) tests)))))
      ("not" (let ((test (aleph--test .child here rows index))) (lambda (r) (not (funcall test r)))))
      ("tag"
       (pcase .op
         ("exists" #'aleph-row-tags)
         ("not-exists" (lambda (r) (null (aleph-row-tags r))))
         ("has-any" (let ((tags (aleph--carriers-of .tags rows)))
                      (lambda (r) (seq-intersection (aleph-row-tags r) tags))))
         ("has-all" (let ((sets (mapcar (lambda (tag) (aleph--carriers-of (list tag) rows)) .tags)))
                      (lambda (r) (cl-every (lambda (tags) (seq-intersection (aleph-row-tags r) tags)) sets))))
         (_ (signal 'aleph-cannot (list (format "a tag clause “%s”" .op))))))
      ("task"
       (pcase .state
         ("todo" (lambda (r) (equal (aleph-row-todo r) "TODO")))
         ("done" (lambda (r) (equal (aleph-row-todo r) "DONE")))
         (_ #'aleph-row-todo)))
      ("block-kind"
       (when (member .is '("link" "number" "date"))
         (signal 'aleph-cannot (list (format "rows that hold a %s" .is))))
       (lambda (r) (equal (aleph--kind r) .is)))
      ("property"
       (let* ((key .key)             ; exact, capitals included, as Aleph reads it
              (held (lambda (r) (cddr (seq-find (lambda (f) (equal (cadr f) key)) (aleph--fields r)))))
              (filled (lambda (r) (seq-remove (lambda (v) (string-empty-p (aleph-row-title v))) (funcall held r))))
              (is (lambda (r want) (cl-some (lambda (v) (aleph--value-matches v want here index)) (funcall held r)))))
         (pcase .op
           ("exists" (lambda (r) (funcall filled r)))
           ("not-exists" (lambda (r) (null (funcall filled r))))
           ((or "has-any" "eq") (lambda (r) (cl-some (lambda (want) (funcall is r want)) .values)))
           ("has-all" (lambda (r) (cl-every (lambda (want) (funcall is r want)) .values)))
           (_ (signal 'aleph-cannot (list (format "a comparison (“%s”) on %s" .op .key)))))))
      ("time"
       (unless (and (equal .op "within") (numberp .days))
         (signal 'aleph-cannot (list (format "“%s” a date" .op))))
       (let ((since (time-subtract nil (* .days 86400))))
         (lambda (r) (when-let* ((time (aleph--row-time r .field))) (time-less-p since time)))))
      ("relation"
       (let ((target (pcase .target ("this" (and here (aleph-row-id here)))
                            ("this-parent" (and here (aleph-row-up here) (aleph-row-id (aleph-row-up here))))
                            (id id))))
         (cond
          ((and (equal .relation "part-of") (not .depth))
           (let ((parts (aleph--parts-of target rows index))) (lambda (r) (member (aleph-row-id r) parts))))
          ((equal .relation "links-to") (lambda (r) (member target (aleph-row-links r))))
          (t (signal 'aleph-cannot (list (format "the relation “%s”" .relation)))))))
      (_ (signal 'aleph-cannot (list (format "a clause Emacs doesn't know, “%s”" .kind)))))))

(defun aleph--listable-p (row)
  "Whether a search may list ROW: a node of yours, out of the Trash."
  (and (aleph-row-id row)
       (> (aleph-row-level row) 0)
       (not (aleph--trashed-p row))
       (not (aleph--day-p row))
       (not (member (aleph--kind row) '("properties" "fields" "template" "options")))
       (not (and (= (aleph-row-level row) 1) (or (aleph--in-p row "tags.org") (aleph--in-p row "properties.org"))))))

(defun aleph--value-p (row)
  "Whether ROW is a value written in a node's field."
  (when-let* ((field (aleph-row-up row)) (box (aleph-row-up field)))
    (equal (aleph--kind box) "properties")))

(defun aleph--query (row)
  "The filter of the search node ROW, or nil."
  (when-let* ((query (aleph--prop row "QUERY")))
    (condition-case nil
        (alist-get 'filter (json-parse-string query :object-type 'alist :array-type 'list :null-object nil :false-object nil))
      (error (signal 'aleph-cannot (list "a query that doesn't read as one"))))))

(defun aleph--stamp (row) (or (aleph--prop row "UPDATED") (aleph--prop row "CREATED") ""))

(defun aleph--results (row rows index)
  "The rows the search node ROW finds, edited last first unless it sorts by text."
  (when-let* ((filter (aleph--query row)))
    (let* ((above (cl-loop for r = row then (aleph-row-up r) while r collect r))
           (test (aleph--test filter (aleph-row-up row) rows index))
           (found (seq-filter (lambda (r) (and (aleph--listable-p r) (not (aleph--value-p r)) (not (memq r above))
                                               (funcall test r)))
                               rows)))
      (aleph--sorted found (equal (aleph--prop row "SORT") "text")))))

(defun aleph--sorted (rows by-text)
  (if by-text
      (sort (copy-sequence rows) (lambda (a b) (string-lessp (aleph--fold (aleph--label a)) (aleph--fold (aleph--label b)))))
    (sort (copy-sequence rows) (lambda (a b) (string-greaterp (aleph--stamp a) (aleph--stamp b))))))

;;;; Going places, and back

(defvar aleph--back nil "The views behind this one.")
(defvar aleph--forward nil "The views you came back from.")
(defvar-local aleph--shown-references 0 "How many nodes link to the one shown.")
(defvar-local aleph--shown nil "The id of the node this buffer is narrowed to.")
(defvar-local aleph--draw nil "The function that draws this page again.")

(defun aleph--view ()
  "This window's view, for `aleph--restore'."
  (list (current-buffer) (point) (window-start) (and (buffer-narrowed-p) (cons (point-min) (point-max))) aleph--shown))

(defun aleph--restore (view)
  (pcase-let ((`(,buffer ,point ,start ,narrow ,shown) view))
    (switch-to-buffer buffer nil t)
    (widen)
    (setq aleph--shown shown)
    (when aleph-view-mode (aleph--decorate))
    (when shown (aleph--narrow shown))
    (unless shown (when narrow (narrow-to-region (car narrow) (cdr narrow))))
    (goto-char (max (point-min) (min point (point-max))))
    (set-window-start nil start t)))

(defun aleph--main-window ()
  "Select the window pages show in: this one, or the one beside the sidebar."
  (when (window-parameter nil 'window-side)
    (select-window (or (seq-find (lambda (w) (not (window-parameter w 'window-side))) (window-list nil 'nomini))
                       (selected-window)))))

(defmacro aleph--go (&rest body)
  "Run BODY, which shows another view, so Back returns here."
  (declare (indent 0))
  (let ((root (make-symbol "root")) (from (make-symbol "from")))
    `(let ((,root (aleph--root)))
       (aleph--main-window)
       (let ((,from (aleph--view)))
         (let ((aleph-root ,root)) ,@body)
         (unless (equal ,from (aleph--view))
           (push ,from aleph--back) (setq aleph--forward nil))
         (aleph--remember ,root)
         (aleph-sidebar--refresh ,root)))))

(defun aleph--step (from to)
  (aleph--main-window)
  (while (and (symbol-value from) (not (buffer-live-p (car (car (symbol-value from)))))) (set from (cdr (symbol-value from))))
  (unless (symbol-value from) (user-error "Nothing to go to"))
  (let ((view (pop (symbol-value from))))
    (push (aleph--view) (symbol-value to))
    (aleph--restore view)))

(defun aleph-back () "Go back to the view before this one." (interactive) (aleph--step 'aleph--back 'aleph--forward))
(defun aleph-forward () "Go to the view you came back from." (interactive) (aleph--step 'aleph--forward 'aleph--back))

(defun aleph--visit (file)
  "Show FILE of the workspace in this window, whole."
  ;; Aleph saved it since: read it again, where Emacs would stop to ask.
  (when-let* ((buffer (find-buffer-visiting file))
              ((not (buffer-modified-p buffer)))
              ((not (verify-visited-file-modtime buffer)))
              ((file-readable-p file)))
    (with-current-buffer buffer (ignore-errors (revert-buffer t t t))))
  (condition-case nil
      (switch-to-buffer (find-file-noselect file) nil t)
    (file-error (user-error "%s isn't on this computer yet: its cloud folder is still downloading it.  Try again in a moment"
                            (file-name-nondirectory file))))
  (widen)
  (setq aleph--shown nil)
  (when aleph-view-mode (aleph--decorate)))   ; what another file changed shows too

(defun aleph--narrow (id)
  "Show only the node ID of this buffer; nil when it isn't here."
  (widen)
  (goto-char (point-min))
  (when (re-search-forward (concat "^[ \t]*:ID:[ \t]+" (regexp-quote id) "[ \t]*$") nil t)
    (if (org-before-first-heading-p) (goto-char (point-min))
      (org-back-to-heading t)
      (dolist (o (overlays-at (point))) (when (overlay-get o 'aleph-kids) (delete-overlay o)))
      ;; On its own page a node goes by its title, not a field's label for it.
      (dolist (o (overlays-in (point) (line-end-position))) (when (overlay-get o 'aleph-label) (delete-overlay o)))
      (org-narrow-to-subtree)
      (setq aleph--shown id))
    t))

(defun aleph--redraw-bullets (&rest _)
  "Draw the arrows by what is folded now."
  (when aleph-view-mode
    (dolist (o (overlays-in (point-min) (point-max)))
      (when (overlay-get o 'aleph-arrow)
        (overlay-put o 'display (if (aleph--folded-p (save-excursion (goto-char (overlay-start o)) (line-end-position)))
                                    "▶" "▼"))))))

(defun aleph-fold-back ()
  "Fold the page back to its top two levels."
  (interactive) (org-cycle-set-startup-visibility) (aleph--redraw-bullets))

(defun aleph-unfold-all ()
  "Unfold everything on the page."
  (interactive) (org-fold-show-all) (aleph--redraw-bullets))

(defun aleph--unfold ()
  "Open the node at point: all of it when it's short, its rows when it's long."
  (if (< (count-matches "^\\*+ " (point-min) (point-max)) 60)
      (org-fold-show-all '(headings blocks))
    (org-fold-hide-subtree) (org-fold-show-entry) (org-fold-show-children))
  (aleph--redraw-bullets))

(defun aleph-open-id (id &rest _)
  "Open the node ID as a page: a search on its results, a day or a node on itself."
  (aleph--go
    (let* ((rows (aleph--rows)) (index (aleph--index rows)) (row (gethash id index)))
      (cond
       ((null row)
        (user-error (if aleph--unread "This node may be in a file that isn't on this computer yet: %s"
                      "No file of this workspace holds this node%s")
                    (mapconcat #'file-name-nondirectory aleph--unread ", ")))
       ((= (aleph-row-level row) 0) (aleph--visit (aleph-row-file row)))
       ((equal (aleph--kind row) "search") (aleph--page (aleph--label row) (lambda () (aleph--draw-search id)) id))
       (t (aleph--visit (aleph-row-file row))
          (aleph--narrow id)
          (setq aleph--shown-references (length (aleph--referring id rows)))
          (aleph--unfold)
          (set-window-start nil (point-min)))))))

;;;; The sections, on the keys Aleph gives them

(defun aleph-notebook () "Open the Notebook." (interactive)
  (aleph--go (aleph--visit (expand-file-name "home.org" aleph-root)) (goto-char (point-min))))
(defun aleph-tags () "Open the tags." (interactive)
  (aleph--go (aleph--visit (expand-file-name "tags.org" aleph-root)) (goto-char (point-min))))
(defun aleph-properties () "Open the properties." (interactive)
  (aleph--go (aleph--visit (expand-file-name "properties.org" aleph-root)) (goto-char (point-min))))
(defun aleph-trash () "Open the Trash." (interactive)
  (let ((file (expand-file-name ".aleph/trash.org" (aleph--root))))
    (unless (file-exists-p file) (user-error "The Trash is empty"))
    (aleph--go (aleph--visit file) (goto-char (point-min)))))
(defun aleph-calendar () "Open the Calendar: every day, the latest first." (interactive)
  (aleph--go (aleph--page "Calendar" #'aleph--draw-calendar)))
(defun aleph-library () "Open the Library: every tagged node, by tag." (interactive)
  (aleph--go (aleph--page "Library" #'aleph--draw-library)))

(defun aleph--days (rows)
  "The Calendar's days, the latest first."
  (sort (seq-filter #'aleph--day-p rows) (lambda (a b) (string-greaterp (aleph-row-title a) (aleph-row-title b)))))

(defun aleph-today ()
  "Open today, or the last day before it that has a page."
  (interactive)
  (let* ((today (format-time-string "%Y-%m-%d"))
         (day (seq-find (lambda (d) (not (string-greaterp (substring (aleph-row-title d) 0 (min 10 (length (aleph-row-title d)))) today)))
                        (aleph--days (aleph--rows)))))
    (unless day (user-error "The Calendar has no days yet"))
    (aleph-open-id (aleph-row-id day))
    (unless (string-prefix-p today (aleph-row-title day))
      (message "Today has no page yet, so this is %s." (aleph--day-title day)))))

(defun aleph-find ()
  "Find a node anywhere in the workspace by typing part of its text."
  (interactive)
  (let ((choices (make-hash-table :test 'equal)))
    (dolist (r (aleph--sorted (seq-filter (lambda (r) (or (aleph--listable-p r) (and (aleph--day-p r) (aleph-row-id r)))) (aleph--rows)) nil))
      (let* ((label (aleph--label r)) (up (aleph-row-up r))
             (line (concat label (propertize (concat "   " (if (= 0 (aleph-row-level up)) (aleph--place r) (aleph--label up))) 'face 'shadow))))
        (while (gethash line choices) (setq line (concat line " ")))
        (puthash line (aleph-row-id r) choices)))
    (let* ((names (hash-table-keys choices))
           (pick (completing-read "Find: " (lambda (text pred action)
                                             (if (eq action 'metadata) '(metadata (display-sort-function . identity))
                                               (complete-with-action action names text pred)))
                                  nil t)))
      (aleph-open-id (gethash pick choices)))))

(defun aleph-search-page ()
  "Search the text of this page."
  (interactive) (call-interactively (if (fboundp 'consult-line) #'consult-line #'isearch-forward)))

(defun aleph-references ()
  "List the nodes that link to the one shown, or to the one at point."
  (interactive)
  (let ((id (or aleph--shown (org-entry-get nil "ID") (user-error "Put the cursor on a node first"))))
    (aleph--go (aleph--page "References" (lambda () (aleph--draw-references id))))))

(defun aleph--place (row)
  (cond ((aleph--trashed-p row) "Trash") ((aleph--in-p row "home.org") "Notebook")
        ((aleph--in-p row "library/") "Library") ((aleph--in-p row "calendar/") "Calendar")
        ((aleph--in-p row "tags.org") "Tags") ((aleph--in-p row "properties.org") "Properties")
        (t (file-name-base (aleph-row-file row)))))

;;;; Pages Emacs draws

(define-derived-mode aleph-page-mode org-mode "Aleph"
  "A page drawn from the workspace's files.
It is no file, and nothing in it saves."
  (setq-local org-startup-folded nil))

(defun aleph--page (title draw &optional shown)
  "Show the page TITLE, drawn by DRAW, in this window."
  (let ((root aleph-root))
    (switch-to-buffer (get-buffer-create (format "%s · %s" title (aleph--name root))) nil t)
    (unless (derived-mode-p 'aleph-page-mode) (aleph-page-mode))
    (setq aleph-root root aleph--draw draw)
    (aleph-refresh)
    (setq aleph--shown nil)
    (when shown (setq-local aleph--page-node shown))
    (goto-char (point-min))
    (aleph--view-setup)))

(defvar-local aleph--page-node nil "The search node this page answers.")

(defun aleph-refresh (&rest _)
  "Draw this page again from the files."
  (interactive)
  (if (not aleph--draw) (revert-buffer nil t)
    (let ((inhibit-read-only t) (at (point)))
      (erase-buffer)
      (funcall aleph--draw)
      (when aleph--unread
        (goto-char (point-min))
        (insert (format "/Not on this computer yet, so left out: %s. Press g to look again./\n"
                        (mapconcat #'file-name-nondirectory aleph--unread ", "))))
      (set-buffer-modified-p nil)
      (setq buffer-undo-list t)
      (aleph--decorate)
      (goto-char (min at (point-max))))))

(defun aleph--insert-row (row level &optional note)
  (insert (make-string level ?*) " " (if (aleph-row-todo row) (concat (aleph-row-todo row) " ") "")
          (format "[[id:%s][%s]]" (aleph-row-id row) (aleph--label row))
          (if note (concat "  " note) "")
          (if (aleph-row-tags row) (concat "  :" (string-join (aleph-row-tags row) ":") ":") "") "\n"))

(defun aleph--draw-calendar ()
  (insert "#+title: Calendar\n")
  (let (month)
    (dolist (day (aleph--days (aleph--rows)))
      (let ((this (substring (aleph-row-title day) 0 7)) (system-time-locale "C") (count (length (aleph-row-kids day))))
        (unless (equal this month)
          (setq month this)
          (insert "* " (format-time-string "%B %Y" (org-time-string-to-time (concat this "-01"))) "\n"))
        (aleph--insert-row day 2 (if (> count 0) (format "(%d)" count)))))))

(defun aleph--draw-library ()
  (insert "#+title: Library\n")
  (let ((by-tag (make-hash-table :test 'equal)) loose)
    (dolist (r (aleph--rows))
      (when (aleph--listable-p r)
        (dolist (tag (aleph-row-tags r)) (push r (gethash tag by-tag)))
        (when (and (null (aleph-row-tags r)) (= (aleph-row-level r) 1) (aleph--in-p r "library/")) (push r loose))))
    (dolist (tag (sort (hash-table-keys by-tag) (lambda (a b) (string-lessp (aleph--fold a) (aleph--fold b)))))
      (let ((rows (gethash tag by-tag)))
        (insert (format "* %s  (%d)\n" tag (length rows)))
        (dolist (r (aleph--sorted rows t)) (aleph--insert-row r 2))))
    (when loose
      (insert (format "* No tag  (%d)\n" (length loose)))
      (dolist (r (aleph--sorted loose t)) (aleph--insert-row r 2))))
  (org-cycle-overview))

(defun aleph--draw-search (id)
  (let* ((rows (aleph--rows)) (index (aleph--index rows)) (row (gethash id index)))
    (insert "#+title: " (aleph--label row) "\n")
    (condition-case err
        (let ((found (aleph--results row rows index)))
          (insert (pcase (length found) (0 "/Nothing matches this search now./\n") (1 "/1 result/\n") (n (format "/%d results/\n" n))))
          (dolist (r found) (aleph--insert-row r 1)))
      (aleph-cannot (insert (format "/Emacs can't run this search: it uses %s. Aleph shows its results./\n" (cadr err)))))
    (when-let* ((own (seq-filter (lambda (k) (or (aleph-row-id k) (aleph-row-ref k))) (aleph-row-kids row)))
                (own (seq-remove (lambda (k) (or (aleph--kind k) (string-empty-p (aleph-row-title k)))) own)))
      (insert "* Written under this search\n")
      (dolist (k own) (aleph--insert-row (or (and (aleph-row-ref k) (gethash (aleph-row-ref k) index)) k) 2)))))

(defun aleph--referring (id rows)
  "The nodes that name ID: in their text, in a field, or by holding a place of it."
  (let (seen)
    (dolist (r rows (nreverse seen))
      (when (and (member id (aleph-row-links r)) (not (aleph--trashed-p r)))
        ;; A place or a value names the node from under the row that holds it.
        (let ((at r))
          (while (and at (or (null (aleph-row-id at)) (equal (aleph--kind at) "properties")) (aleph-row-up at))
            (setq at (aleph-row-up at)))
          (when (and (aleph-row-id at) (not (equal (aleph-row-id at) id))) (cl-pushnew at seen)))))))

(defun aleph--draw-references (id)
  (let* ((rows (aleph--rows)) (row (gethash id (aleph--index rows))) (seen (aleph--referring id rows)))
    (insert "#+title: References to " (if row (aleph--label row) "this node") "\n")
    (if (null seen) (insert "/Nothing links here./\n")
      (dolist (r (aleph--sorted seen nil)) (aleph--insert-row r 1 (concat "· " (aleph--place r)))))))

;;;; How a workspace file looks

(defvar-keymap aleph-bullet-map
  :doc "The mouse on a row's bullet."
  "<mouse-1>" #'aleph-click-bullet "<mouse-2>" #'aleph-click-bullet
  "<double-mouse-1>" #'aleph-click-open "<down-mouse-1>" #'ignore)

(defvar-keymap aleph-search-map
  :doc "The mouse on a search's title."
  "<mouse-1>" #'aleph-click-open "<mouse-2>" #'aleph-click-open)

(defun aleph--search-here-p ()
  "Whether the row at point is a search node of a file."
  (and buffer-file-name (org-at-heading-p) (equal (org-entry-get nil "KIND") "search")))

(defun aleph--hide (beg end &optional kids)
  "Hide BEG to END.
Both ends sit before a line break, as Org's folds do: hiding the last
break as well would run a folded row into the next one."
  (when (< beg end)
    (let ((o (make-overlay beg end)))
      (overlay-put o 'aleph t) (overlay-put o 'invisible 'aleph) (overlay-put o 'evaporate t)
      (when kids (overlay-put o 'aleph-kids t)))))

(defun aleph--count (row rows index)
  "The tasks done and found by the search ROW, as Aleph counts them: 0/16."
  (let ((tasks (seq-filter #'aleph-row-todo (ignore-errors (aleph--results row rows index)))))
    (when tasks (format "%d/%d" (seq-count (lambda (r) (equal (aleph-row-todo r) "DONE")) tasks) (length tasks)))))

(defun aleph--decorate-title (beg end row rows index)
  "Draw what Aleph shows beside the title from BEG to END.
That is ROW's icon, count, state and tags; ROWS and INDEX are the workspace's."
  (let* ((search (equal (aleph--kind row) "search"))
         (node (and (aleph-row-ref row) (gethash (aleph-row-ref row) index)))
         (icon (aleph--prop (or node row) "ICON"))
         (before (concat (and node (pcase (aleph-row-todo node) ("DONE" "☑ ") ("TODO" "☐ "))) (and icon (concat icon " "))))
         (count (and search (aleph--count row rows index)))
         (after (cond (count (propertize (concat "  " count) 'face 'shadow))
                      ((and node (aleph-row-tags node))
                       (mapconcat (lambda (tag) (concat "  " (propertize (concat " " tag " ") 'face (if (facep 'org-modern-tag) 'org-modern-tag 'org-tag)))) (aleph-row-tags node) "")))))
    (when (and (< beg end) (or search node (not (string-empty-p before))))
      (let ((o (make-overlay beg end)))
        (overlay-put o 'aleph t) (overlay-put o 'evaporate t)
        (unless (string-empty-p before) (overlay-put o 'before-string before))
        ;; Drawn as part of the title's last letter: a string of its own at the
        ;; line's end is lost before a hidden drawer, and shows through a fold.
        (when after
          (let* ((at (if node (- end 3) (1- end))) (last (make-overlay at (1+ at)))
                 (done (and node (equal (aleph-row-todo node) "DONE"))))
            (overlay-put last 'aleph t) (overlay-put last 'evaporate t)
            (overlay-put last 'display
                         (concat (propertize (buffer-substring-no-properties at (1+ at)) 'face
                                             (cond (done '(:strike-through t :inherit shadow)) (node 'org-link)
                                                   (t (nth (mod (1- (aleph-row-level row)) 8) org-level-faces))))
                                 after))))
        (when (and node (equal (aleph-row-todo node) "DONE")) (overlay-put o 'face '(:strike-through t :inherit shadow)))
        (when search
          (overlay-put o 'mouse-face 'highlight)
          (overlay-put o 'help-echo "Click to see what this search finds")
          (overlay-put o 'keymap aleph-search-map))))))

(defun aleph--value-label (row)
  "The label ROW's holder shows it under, or nil when that is its own title.
A node written in full under a field keeps such a label in its drawer.  The
zero-width spaces are the file's: one alone is an escape, a pair is one."
  (when-let* ((label (aleph--prop row "VALUE_LABEL")))
    (replace-regexp-in-string "\u200b\u200b?" (lambda (m) (substring m 1)) label t t)))

(defun aleph--draw-value-label (beg end row)
  "Show ROW's label as a value over its title, from BEG to END."
  (when-let* ((label (aleph--value-label row)) ((< beg end)) ((not (string-empty-p label))))
    (let ((o (make-overlay beg end)))
      (overlay-put o 'aleph t) (overlay-put o 'aleph-label t) (overlay-put o 'evaporate t)
      (overlay-put o 'help-echo (concat "The node is " (aleph--label row)))
      (overlay-put o 'display (propertize label 'face (nth (mod (1- (aleph-row-level row)) 8) org-level-faces))))))

(defun aleph--decorate ()
  "Hide the drawers and draw the bullets.
A dot has nothing under it, a ring is a search, an arrow says what is folded."
  (let* ((file buffer-file-name) (rows (and file (aleph--rows aleph-root))) (index (and file (aleph--index rows))) (mark nil))
    (save-excursion
      (save-restriction
        (widen)
        (remove-overlays (point-min) (point-max) 'aleph t)
        (goto-char (point-min))
        (when (looking-at "[ \t]*:PROPERTIES:[ \t]*$")
          (when (re-search-forward "^[ \t]*:END:[ \t]*\n" nil t) (aleph--hide (point-min) (point))))
        (goto-char (point-min))
        (when (re-search-forward "^#\\+title: *" nil t)
          (let ((o (make-overlay (line-beginning-position) (point))))
            (overlay-put o 'aleph t) (overlay-put o 'display "")))
        ;; The line Aleph ends a file it saved with (#1845) is its record of
        ;; that save, no note of the last row: hidden, as the drawers are.
        (goto-char (point-max))
        (when (and (re-search-backward "^# Written by Aleph: [0-9a-f]\\{40\\}$" nil t)
                   (save-excursion (forward-line 1) (eobp)))
          (setq mark (point))
          (aleph--hide (max (point-min) (1- (point))) (line-end-position)))
        (goto-char (point-min))
        (while (re-search-forward "^\\(\\*+\\) \\(?:\\(?:TODO\\|DONE\\) \\)?" nil t)
          (let* ((title (point)) (eol (line-end-position)) (star (1- (match-end 1)))
                 (level (- (match-end 1) (match-beginning 1)))
                 (next (save-excursion (if (re-search-forward "^\\*+ " nil 'move) (line-beginning-position) (point-max))))
                 (kids (save-excursion (goto-char next) (and (looking-at "\\(\\*+\\) ") (> (- (match-end 1) (match-beginning 1)) level))))
                 (body eol) id search o)
            (goto-char eol)
            (when (re-search-forward "^[ \t]*:PROPERTIES:[ \t]*$" next t)
              (let ((from (1- (line-beginning-position))))
                (when (re-search-forward "^[ \t]*:END:[ \t]*$" next t)
                  (setq body (point))
                  (aleph--hide from body)
                  (save-excursion
                    (goto-char from)
                    (setq search (save-excursion (re-search-forward "^[ \t]*:KIND:[ \t]+search[ \t]*$" body t))
                          id (and (re-search-forward "^[ \t]*:ID:[ \t]+\\(.*?\\)[ \t]*$" body t) (match-string-no-properties 1)))))))
            (when file
              (let* ((text (buffer-substring-no-properties title eol))
                     (row (or (and id (gethash id index))
                              (and (not id) (string-match (concat "\\`" aleph--link "\\'") text) (make-aleph-row :ref (match-string 1 text)))))
                     (end (save-excursion (goto-char title) (if (re-search-forward "[ \t]+:[[:alnum:]_@#%:]+:[ \t]*$" eol t) (match-beginning 0) eol))))
                (when row
                  (aleph--decorate-title title end row rows index)
                  (aleph--draw-value-label title end row))
                ;; As in Aleph, a search lists what it finds; what was written
                ;; under it is on its page.
                (when (and search kids)
                  (let ((last (save-excursion
                                (if (re-search-forward (format "^\\*\\{1,%d\\} " level) nil 'move) (line-beginning-position) (point-max)))))
                    (aleph--hide (1- next) (if (eq (char-before last) ?\n) (1- last) last) t)))))
            (setq o (make-overlay star (1+ star)))
            (overlay-put o 'aleph t)
            (overlay-put o 'evaporate t)
            (overlay-put o 'keymap aleph-bullet-map)
            (overlay-put o 'pointer 'hand)
            (cond (search (overlay-put o 'display "○"))
                  ((not (or kids (save-excursion (goto-char body) (skip-chars-forward " \t\n") (< (point) (min next (or mark next))))))
                   (overlay-put o 'display "•"))
                  (t (overlay-put o 'aleph-arrow t)))
            (goto-char eol)))
        (aleph--redraw-bullets)))))

(defun aleph--folded-p (eol)
  "Whether the row whose title ends at EOL is folded.
Its first row under it is hidden, or its text when it has none."
  (save-excursion
    (save-match-data
      (goto-char eol)
      (let ((level (save-excursion (beginning-of-line) (skip-chars-forward "*"))))
        (org-fold-folded-p (if (and (re-search-forward "^\\*+ " nil t) (> (- (point) (match-beginning 0) 1) level))
                               (match-beginning 0) eol)
                           'outline)))))

(defun aleph-toggle ()
  "Fold or unfold the row at point; on a search, open its results."
  (interactive)
  (cond ((and (org-at-heading-p) (seq-some (lambda (o) (equal (overlay-get o 'display) "•"))
                                           (overlays-in (line-beginning-position) (line-end-position))))
         (message "Nothing is under this row.  Enter opens it"))
        ((aleph--search-here-p) (aleph-open-id (org-entry-get nil "ID")))
        ((not (org-at-heading-p)) (org-cycle))
        ;; Two states, as in Aleph: folded, or open on the rows under it.
        ((aleph--folded-p (line-end-position)) (org-fold-show-entry) (org-fold-show-children) (aleph--redraw-bullets))
        (t (org-fold-hide-subtree) (aleph--redraw-bullets))))

(defun aleph-open ()
  "Follow the link at point, or open the row at point as a page."
  (interactive)
  (let ((context (org-element-lineage (org-element-context) '(link) t)))
    (cond (context (org-open-at-point))
          ((org-at-heading-p)
           (let ((id (org-entry-get nil "ID")) (title (org-get-heading t t t t)))
             (cond (id (aleph-open-id id))
                   ((string-match aleph--link title) (aleph-open-id (match-string 1 title)))
                   (t (org-cycle)))))
          (t (forward-line 1)))))

(defun aleph-click-bullet (event) "Fold or unfold the row clicked." (interactive "e")
  (mouse-set-point event) (beginning-of-line) (aleph-toggle))
(defun aleph-click-open (event) "Open what was clicked: its link, or its row as a page." (interactive "e")
  (mouse-set-point event) (aleph-open))

(defvar-keymap aleph-view-mode-map
  :doc "Keys in a workspace's files and pages while they are read-only."
  "TAB" #'aleph-toggle "<tab>" #'aleph-toggle
  "RET" #'aleph-open "<return>" #'aleph-open
  "s-<return>" #'aleph-open "s-." #'aleph-open
  "s-<mouse-1>" #'aleph-click-open "S-s-<mouse-1>" #'aleph-click-open
  "<left-fringe> <mouse-1>" #'ignore "<left-margin> <mouse-1>" #'ignore
  "s-f" #'aleph-find "s-r" #'aleph-references
  "t" #'aleph-today "f" #'aleph-find "r" #'aleph-references "s" #'aleph-sidebar
  "1" #'aleph-calendar "2" #'aleph-notebook "5" #'aleph-library "6" #'aleph-tags
  "7" #'aleph-properties "8" #'aleph-trash
  "b" #'aleph-back "w" #'aleph-forward
  "s-<left>" #'aleph-back "s-<right>" #'aleph-forward
  "g" #'aleph-refresh "q" #'aleph-back
  "n" #'org-next-visible-heading "p" #'org-previous-visible-heading)

;; Two packages people pair with Org; neither is needed.
(declare-function org-appear-mode "ext:org-appear")
(declare-function consult-line "ext:consult")
(defvar-local aleph--appear nil "Whether org-appear was on before this view.")

(define-minor-mode aleph-view-mode
  "Read a workspace as Aleph shows it: no drawers, links that follow, pages."
  :lighter " Aleph" :keymap aleph-view-mode-map
  (if aleph-view-mode
      (progn
        ;; Showing a link as written when it is pressed moves it from under
        ;; the pointer, and the click becomes a selection.
        (when (bound-and-true-p org-appear-mode) (setq aleph--appear t) (org-appear-mode -1))
        (unless (bound-and-true-p org-indent-mode) (org-indent-mode 1))
        (visual-line-mode 1)
        (add-hook 'org-cycle-hook #'aleph--redraw-bullets nil t)
        (add-to-invisibility-spec 'aleph)
        ;; The bullet says what is folded, so a fold needs no dots.
        (setq buffer-display-table (or (copy-sequence buffer-display-table) (make-display-table)))
        (set-display-table-slot buffer-display-table 'selective-display [])
        (setq-local mouse-1-click-follows-link t   ; however long the button is held
                    header-line-format '(:eval (aleph--header)))
        (aleph--decorate))
    (remove-overlays (point-min) (point-max) 'aleph t)
    (remove-from-invisibility-spec 'aleph)
    (setq buffer-display-table nil header-line-format nil)
    (kill-local-variable 'mouse-1-click-follows-link)
    (remove-hook 'org-cycle-hook #'aleph--redraw-bullets t)
    (when aleph--appear (org-appear-mode 1))))

(defun aleph--button (label command)
  (propertize label 'mouse-face 'highlight 'help-echo (documentation command)
              'keymap (let ((map (make-sparse-keymap)))
                        (define-key map [header-line mouse-1]
                                    (lambda (event) (interactive "e")
                                      (select-window (posn-window (event-start event)))
                                      (call-interactively command)))
                        map)))

(defun aleph--header ()
  (concat " " (aleph--button "‹ Back" #'aleph-back) "   " (aleph--button "Forward ›" #'aleph-forward)
          "   " (propertize (if aleph--draw (buffer-name)
                              (concat (cond ((null buffer-file-name) "")
                                            ((not (derived-mode-p 'org-mode)) (file-name-nondirectory buffer-file-name))
                                            (t (aleph--place (make-aleph-row :file buffer-file-name))))
                                      " · " (aleph--name (or aleph-root "")))) 'face 'bold)
          (if aleph--shown (concat "   " (aleph--button (format "References (%d)" aleph--shown-references) #'aleph-references)) "")))

(defun aleph--view-setup ()
  "Read-only reads as Aleph does; writable shows the file as it is written."
  (when aleph-root (aleph-view-mode (if buffer-read-only 1 -1))))

(defun aleph--setup-buffer ()
  "Set up a workspace's file, or one of its pages, as it opens."
  (when-let* ((root (or aleph-root (aleph--root-of buffer-file-name))))
    (setq aleph-root root)
    (setq-local org-use-tag-inheritance nil)   ; Aleph's tags don't pass to children
    (add-hook 'read-only-mode-hook #'aleph--view-setup nil t)
    (add-hook 'after-revert-hook #'aleph--after-revert nil t)
    (read-only-mode 1)))

(defun aleph--setup-page ()
  (add-hook 'read-only-mode-hook #'aleph--view-setup nil t)
  (setq-local org-use-tag-inheritance nil)
  (read-only-mode 1))

(add-hook 'aleph-page-mode-hook #'aleph--setup-page)

;; Aleph saves while you read: hide the new drawers, and stay on the page.

(defun aleph--after-revert ()
  (when aleph-view-mode (add-to-invisibility-spec 'aleph) (aleph--decorate) (aleph--redraw-bullets))
  (when aleph--shown (let ((at (point)))
                       (if (aleph--narrow aleph--shown) (progn (aleph--unfold) (goto-char (max (point-min) (min at (point-max)))))
                         (setq aleph--shown nil)))))

;;;; Links

(defun aleph--id-open (open id &rest args)
  "Open ID as a page in a workspace; elsewhere, as Org does with OPEN and ARGS."
  (if aleph-root (aleph-open-id id) (apply open id args)))
(defun aleph--open-file (open path &rest args)
  "Open an attachment in this window, so Back returns to the page.
Aleph writes its PATH from the workspace's folder, wherever the note is."
  (if (not aleph-root) (apply open path args)
    (let ((file (expand-file-name (substitute-in-file-name path) aleph-root)) (root aleph-root))
      (unless (file-exists-p file) (user-error "%s isn't in this workspace" path))
      (aleph--go
        (let ((org-link-frame-setup '((file . find-file))) (before (current-buffer)))
          (apply open file args)
          (unless (or (eq (current-buffer) before) (derived-mode-p 'org-mode))
            (setq aleph-root root header-line-format '(:eval (aleph--header)))
            (let ((map (make-sparse-keymap)))
              (set-keymap-parent map (current-local-map))
              (dolist (key '("q" "s-<left>")) (keymap-set map key #'aleph-back))
              (use-local-map map))))))))

;;;; The sidebar

(defcustom aleph-sidebar-width 34
  "How many letters wide the sidebar is."
  :type 'natnum)

(define-derived-mode aleph-sidebar-mode special-mode "Aleph"
  "The workspace's sections, favorites and latest days."
  (setq-local cursor-type nil mode-line-format nil truncate-lines t)
  (setq-local mouse-1-click-follows-link t))
(pcase-dolist (`(,key . ,command)
               '(("s-f" . aleph-find) ("f" . aleph-find) ("t" . aleph-today) ("s" . aleph-sidebar)
                 ("1" . aleph-calendar) ("2" . aleph-notebook) ("5" . aleph-library) ("6" . aleph-tags)
                 ("7" . aleph-properties) ("8" . aleph-trash) ("TAB" . forward-button)))
  (keymap-set aleph-sidebar-mode-map key command))

(defun aleph--key (mac other)
  "The key to show: MAC with ⌘ in a Mac window, else OTHER."
  (if (and (eq (window-system) 'ns) (eq (bound-and-true-p ns-command-modifier) 'super)) mac other))

(defun aleph-sidebar--line (label action &optional key)
  (insert "  ")
  (insert-text-button (truncate-string-to-width label (- aleph-sidebar-width (if key 10 6)) nil nil "…")
                      'help-echo label 'action (lambda (_) (funcall action)) 'follow-link t 'face 'default 'mouse-face 'highlight)
  (when key (insert (propertize " " 'display '(space :align-to (- right 5))) (propertize key 'face 'shadow)))
  (insert "\n"))

(defun aleph-sidebar--refresh (root)
  "Draw the sidebar for the workspace in ROOT, when it shows."
  (when-let* ((buffer (get-buffer "*Aleph*")) ((get-buffer-window buffer)))
    (aleph-sidebar--draw buffer root)))

(defun aleph-sidebar--draw (buffer root)
  (let* ((rows (aleph--rows root)) (index (aleph--index rows)))
    (with-current-buffer buffer
      (let ((inhibit-read-only t) (at (point)))
        (erase-buffer)
        (setq aleph-root root)
        (insert "\n  " (propertize (aleph--name root) 'face 'bold) "\n\n")
        (aleph-sidebar--line "Today" #'aleph-today (aleph--key "⇧⌘1" "t"))
        (aleph-sidebar--line "Calendar" #'aleph-calendar (aleph--key "⌘1" "1"))
        (aleph-sidebar--line "Notebook" #'aleph-notebook (aleph--key "⌘2" "2"))
        (aleph-sidebar--line "Library" #'aleph-library (aleph--key "⌘5" "5"))
        (aleph-sidebar--line "Tags" #'aleph-tags (aleph--key "⌘6" "6"))
        (aleph-sidebar--line "Properties" #'aleph-properties (aleph--key "⌘7" "7"))
        (aleph-sidebar--line "Trash" #'aleph-trash (aleph--key "⌘8" "8"))
        (aleph-sidebar--line "Find a node…" #'aleph-find (aleph--key "⌘F" "f"))
        (when-let* ((pins (seq-filter (lambda (r) (and (aleph--in-p r "favorites.org") (aleph-row-ref r))) rows)))
          (insert "\n  " (propertize "Favorites" 'face 'shadow) "\n")
          (dolist (r pins)
            (aleph-sidebar--line (aleph--label (or (gethash (aleph-row-ref r) index) r)) (lambda () (aleph-open-id (aleph-row-ref r))))))
        (insert "\n  " (propertize "Latest days" 'face 'shadow) "\n")
        (dolist (day (seq-take (seq-remove (lambda (d) (string-greaterp (aleph-row-title d) (format-time-string "%Y-%m-%d~"))) (aleph--days rows)) 7))
          (aleph-sidebar--line (string-remove-suffix (concat " " (substring (aleph-row-title day) 0 4)) (aleph--day-title day))
                               (let ((id (aleph-row-id day))) (lambda () (aleph-open-id id)))))
        (when (cdr (aleph-workspaces))
          (insert "\n")
          (aleph-sidebar--line "Other workspaces…" (lambda () (call-interactively #'aleph-choose-workspace))))
        (goto-char (min at (point-max)))))))

(defun aleph-sidebar ()
  "Show or hide the sidebar."
  (interactive)
  (if-let* ((window (get-buffer-window "*Aleph*"))) (delete-window window)
    (let ((root (aleph--root)) (buffer (get-buffer-create "*Aleph*")))
      (with-current-buffer buffer (unless (derived-mode-p 'aleph-sidebar-mode) (aleph-sidebar-mode)))
      (aleph-sidebar--draw buffer root)
      (display-buffer-in-side-window
       buffer `((side . left) (window-width . ,aleph-sidebar-width) (dedicated . t)
                (window-parameters (no-delete-other-windows . t)))))))

;;;; Opening a workspace

(defun aleph--open (root)
  (aleph--main-window)
  (setq aleph--last-root root)
  (aleph--remember root)
  (let ((aleph-root root)) (aleph--go (aleph--visit (expand-file-name "home.org" root)) (goto-char (point-min))))
  (unless (get-buffer-window "*Aleph*") (aleph-sidebar)))

;;;###autoload
(defun aleph-open-workspace ()
  "Open the workspace Aleph has open."
  (interactive)
  (aleph--open (or (car (aleph-workspaces)) (user-error "No Aleph workspace found in %s" aleph-config-file))))

;;;###autoload
(defun aleph-choose-workspace (root)
  "Open the workspace in the folder ROOT."
  (interactive
   (list (let ((known (mapcar #'abbreviate-file-name (aleph-workspaces))) (other "Another folder…"))
           (let ((pick (if known (completing-read "Aleph workspace: " (append known (list other)) nil t) other)))
             (if (equal pick other) (read-directory-name "Workspace folder: " nil nil t) pick)))))
  (unless (aleph--workspace-dir-p root) (user-error "%s isn't an Aleph workspace: it holds no home.org" root))
  (aleph--open (aleph--dir root)))

;;;; Turning it on

(defvar-keymap aleph-mode-map
  :doc "Aleph's own keys for its sections, on ⌘ on a Mac."
  "s-1" #'aleph-calendar "s-2" #'aleph-notebook "s-5" #'aleph-library "s-6" #'aleph-tags
  "s-7" #'aleph-properties "s-8" #'aleph-trash "s-!" #'aleph-today "S-s-1" #'aleph-today
  "s-[" #'aleph-back "s-]" #'aleph-forward "s-\\" #'aleph-sidebar)

(easy-menu-define aleph-menu aleph-mode-map "Read Aleph's workspaces."
  '("Aleph"
    ["Open the workspace Aleph has open" aleph-open-workspace]
    ["Open another workspace…" aleph-choose-workspace]
    ["Sidebar" aleph-sidebar :style toggle :selected (get-buffer-window "*Aleph*")]
    "---"
    ["Today" aleph-today]
    ["Calendar" aleph-calendar]
    ["Notebook" aleph-notebook]
    ["Library" aleph-library]
    ["Tags" aleph-tags]
    ["Properties" aleph-properties]
    ["Trash" aleph-trash]
    "---"
    ["Find a node…" aleph-find]
    ["Search this page…" aleph-search-page]
    ["Open this row as a page" aleph-open :active aleph-view-mode]
    ["References to this node" aleph-references :active aleph-view-mode]
    ["Back" aleph-back :active aleph--back]
    ["Forward" aleph-forward :active aleph--forward]
    "---"
    ["Fold back to the top two levels" aleph-fold-back :active (derived-mode-p 'org-mode)]
    ["Unfold everything" aleph-unfold-all :active (derived-mode-p 'org-mode)]
    ["Show the file as written, and allow editing" read-only-mode
     :active buffer-file-name :style toggle :selected (not buffer-read-only)]))

;;;###autoload
(define-minor-mode aleph-mode
  "Open Aleph's workspaces as Aleph shows them, wherever Emacs meets one."
  :global t :keymap aleph-mode-map
  (cond
   (aleph-mode
    ;; Late, so the packages that style Org buffers have run.
    (add-hook 'org-mode-hook #'aleph--setup-buffer 90)
    (advice-add 'org-id-open :around #'aleph--id-open)
    (advice-add 'org-open-file :around #'aleph--open-file)
    ;; Aleph writes a reference placement as [[ref:ID][label]].
    (org-link-set-parameters "ref" :follow #'org-id-open :export (lambda (_path desc &rest _) desc)))
   (t
    (remove-hook 'org-mode-hook #'aleph--setup-buffer)
    (advice-remove 'org-id-open #'aleph--id-open)
    (advice-remove 'org-open-file #'aleph--open-file))))

(provide 'aleph)
;;; aleph.el ends here
