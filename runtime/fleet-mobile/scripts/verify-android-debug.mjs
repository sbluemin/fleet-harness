#!/usr/bin/env node
import { verifyPromotedApk } from "./lib/android-promote.mjs";

verifyPromotedApk("debug", process.argv[2]);
