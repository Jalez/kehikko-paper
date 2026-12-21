import { test } from 'bun:test'
import { checkCoverage } from './journey.ts'

test('each documented journey has one scenario and one binding', checkCoverage)
