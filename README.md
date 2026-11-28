# Synergies4 Partner Advisory Council

Clickable prototype (Build 31). AI digital twins of the five Synergies4 partners debate a visitor's question in a 3D boardroom and return one recommendation through Coach Luma.

## What is here

- `index.html` is the whole page: layout, 3D room (Three.js), prepared session, one-pager and branded PDF export.

## Standalone preview limits

This is a static page. It runs the prepared PMO session end to end: the room, chatter, the partners' question, debates, recommendation, the conclusion one-pager and the PDF download.

These features depend on services that only exist when the page is hosted inside Claude, and are switched off here:

- Live council answers to any question
- Coach Luma's Claude voice (the browser voice is used instead) and the Speak buttons
- The partner knowledge archive, agreement votes, guest seats and engagement requests

To make those work on the open web, the site needs its own backend with a Claude API key and a database.

## Status

Twin views are inferred from draft partner profiles and are not approved partner positions.
