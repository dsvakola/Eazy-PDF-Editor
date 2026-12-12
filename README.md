# Eazy PDF Editor

<p align="center">
  <img src="assets/logo.png" width="128" height="128" alt="Eazy PDF Editor Logo">
</p>

**Eazy PDF Editor** is a fast, modern, and 100% lossless desktop PDF Editor, Viewer, and Creator developed by **Prof. Dattaraj S. Vidyasagar** and **Prof. Yash D. Vidyasagar** for **Vidyasagar Academy**.

---

## 🌟 Key Features

### 1. 🔄 100% Lossless PDF Creation & Merging
- **Native Vector Stream Copying**: Existing PDF pages, vector glyphs, and TrueType fonts are copied directly without rasterization or blurriness.
- **Direct Image Embedding**: JPG images are embedded directly via `/DCTDecode` with **zero re-compression**. PNG images are embedded losslessly via `/FlateDecode`.
- **Multi-File Queue**: Drag and drop multiple PDFs and images (JPG, PNG, WebP, BMP, GIF).
- **Page Ranges & Rotation**: Specify custom page ranges (e.g. `1-5, 8, 10-end`) and rotate individual pages before creating.

### 2. 🔒 Comprehensive Security & Protection (Enterprise Grade)
- **Create password for opening**: Restrict opening to authorized users.
- **Lock printing**: Prevent unauthorized printing.
- **Lock copying**: Protect content from being selected or copied.
- **Lock modifying**: Prevent content tampering or page edits.
- Standard RC4-128 permissions encryption compatible with all PDF viewers.

### 3. 📖 Professional PDF Editor & Viewer
- Multi-tab viewing, thumbnail sidebar, table of contents outline, notes & edits panel, and bottom status bar.
- **Edit & Annotate**: Inline Text Boxes (font, size, bold, italic, color, whiteout-replace fill), Freehand Pen / Marker, Whiteout & Redact boxes, Shapes (Rectangle, Ellipse, Line, Arrow), Stamps, Image Insertion, Highlight (multi-color), Underline, Strikethrough, and Sticky Notes with full **Undo / Redo**.
- **Fill & Sign**: Reusable local signatures (Draw, Type, or Upload Image) and interactive AcroForm PDF form filling.
- **Page Organizer & Document Tools**: Reorder pages via drag-and-drop, rotate, duplicate, insert blank pages, merge/insert pages from other PDFs, extract/split pages, crop pages, add watermarks, add headers/footers/page numbers, edit metadata, and export pages as PNG/JPG images.
- **Reading Modes**: Continuous scroll, single page, two-page facing spread, Auto-Scroll (`Ctrl+Shift+H`), Read Out Loud, Presentation mode (`F5`), and 3 built-in reading themes (Light, Dark, Sepia).

### 4. 🖨️ Eazy PDF Editor Printer
- The installer adds an **Eazy PDF Editor** printer to Windows. Print from any program (Word, Excel, a browser...) and the document opens in Eazy PDF Editor as a PDF.
- The first time you print, you choose a folder. After that, every printed document is saved there without asking again. Change it any time from **File > Printer Save Folder…**.
- It uses Windows' own "Microsoft Print to PDF" driver, so no extra driver is installed. The installer needs administrator rights and installs for all users. The portable version does not add the printer.

### 5. 🛡️ 100% Offline & Private
- Completely offline local processing. Zero telemetry, zero analytics, zero network uploads.
- Read our [Privacy Policy](privacy-policy.md).

---

## 💻 Developers & Publisher
- **Developers**: Prof. Dattaraj S. Vidyasagar & Prof. Yash D. Vidyasagar
- **Developed for**: Vidyasagar Academy
- **Website**: [https://vsa.edu.in/software/](https://vsa.edu.in/software/)
- **Email**: [softinquiry@vsa.edu.in](mailto:softinquiry@vsa.edu.in)
- **License**: GNU General Public License v3.0 ([LICENSE.txt](LICENSE.txt))

---

## 🛠️ Build from Source

Requirements:
- [Node.js](https://nodejs.org) (LTS), used only by the build tools
- [pnpm](https://pnpm.io/installation)
- [Rust](https://rustup.rs) (stable, MSVC), for the printer helper in `printer-helper/`

```powershell
pnpm install      # install dependencies
pnpm start        # run in development mode
```

To build, double-click `BUILD-INSTALLER.bat`. It runs `pnpm install` and the build, then places exactly two files in the `Release` folder:
- `EazyPDFEditor_<version>_Setup.exe` (installer)
- `EazyPDFEditor_<version>_Portable.exe` (runs without installation)

---

## Third-party fonts

Noto Sans and Noto Sans Devanagari (SIL Open Font License 1.1) are bundled so that Marathi, Hindi and other non-Latin text is saved correctly in PDFs. The licence text is in `src/renderer/fonts/OFL.txt`.
