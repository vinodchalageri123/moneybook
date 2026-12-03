# Money Book

A small installable web app for tracking daily spending, bills and savings goals.
App code only: entries live in a private Supabase database protected by row-level security, never in this repo.
Setup steps are in `SETUP.md`.

## Add from a payment screenshot
Transactions → "Add from a payment screenshot" (or the button on the Add entry screen). Pick one or more GPay / PhonePe
payment-history screenshots. They are read on the phone with Tesseract.js (files in `vendor/ocr/`, Apache-2.0); the
picture is never uploaded. Payees you categorise are remembered in your settings, and payments already in Money Book
(same day, same amount) are unticked so nothing is counted twice.
