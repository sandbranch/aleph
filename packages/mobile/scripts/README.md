Helper scripts for the phone app: its TestFlight upload and its fonts.
`cards-workspace.py` builds an invented workspace (Cards of each kind, a Fit search, 300 cards on 12-megapixel JPEGs) to open in the simulator with `-AlephFolder`.
`cards-pixels.py` reads a simulator screenshot's pixels to check a bullet or task box against its title's capitals, and a picture band's size (backlog #1773).
`page-open-workspace.py` builds an invented workspace of 100,000 nodes, a plain page and a heavy one, for the page-open probe (`Aleph/PageOpenProbe.swift`, backlog #1818).
