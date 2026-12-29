// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
// Previously saved sessions can be longer than the eight hex digits generated today.
export const SESSION_ID = /^[a-z0-9]{4,32}$/;
