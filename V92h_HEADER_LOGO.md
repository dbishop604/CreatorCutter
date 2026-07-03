# v92h — Auto Post Builder header + gear logo

- Top-left header now reads **AUTO POST BUILDER** ("AUTO POST" light weight, "BUILDER" bold) with **by EMPOWERTOOLS** underneath (EMPOWERTOOLS in gold).
- Replaced the placeholder flower icon with your actual gold→orange gear logo.
- Logo is embedded inline (base64) in App.jsx, so there is NO separate image file to place — the header renders on its own.
- New CSS lives at the bottom of src/style.css under "Auto Post Builder brand lockup".

## Files changed
- src/App.jsx  — header block (~line 1367)
- src/style.css — appended .brandWrap / .brandLogo / .brand / .brandBy rules

Everything else is unchanged from v92g.
