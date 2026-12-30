# UP Cebu GWA Calculator

A Chrome extension for UP Cebu students. It adds a GWA window to AMIS and a full-page planner.

- **AMIS window**: overall GWA, a chart of every semester, subjects you can leave out, and grades you can change. Minimized, it is a small button that shows no grades.
- **Semesters**: reads your course from AMIS and asks how you want to plan: fill in what's left of the study plan, or choose your own subjects. Every subject can be edited, finished semesters included. Importing again keeps your edits, and subjects you removed can be brought back from the study plan. It shows which Latin honors and scholar awards are still possible, and you can type grades or fill them in from a target.
- **Subject grades**: enter a syllabus (parts, weights, scores) to get your grade so far, the best grade you can still get, and the score you need on everything you are waiting for. **Fill** puts those scores in the blanks and leaves the ones you typed alone; they show in green in the grade breakdown. Parts can be a list or columns, and Enter or the arrow keys move between scores. Open one from its **Breakdown** link in your semesters.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose this folder.
3. Log in to AMIS, click **Import my grades** in the GWA window, then **Open planner**.

After updating the files, press reload on the extension and refresh your AMIS and planner tabs.

Everything stays in your browser's local extension storage.

## Develop

- `node --test` checks the grade math in `engine.js`.
- `node tools/build-study-plans.mjs` rebuilds `study-plans.js` from the registrar's PDFs (needs `pdftotext`). Run it when the registrar publishes a new curriculum, after updating the links in the script.
