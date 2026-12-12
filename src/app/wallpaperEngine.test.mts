/**
 * The follower's decision, without a window: which probe results are worth interrupting for.
 * Node 24 runs *.test.mts natively: node --test src/app/
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { shouldWarn, warnedId, type WeProbe as WeWallpaper } from './weFollow.ts'

const scene: WeWallpaper = {
  running: true,
  path: null,
  title: 'Scene Thing',
  kind: null,
  reason: '“Scene Thing” is a scene wallpaper — Wallpaper Engine renders it itself',
}

const video: WeWallpaper = {
  running: true,
  path: 'F:/x/Paccha Animation.mp4',
  title: 'Paccha Animation',
  kind: 'video',
  reason: null,
}

test('a wallpaper that can be mirrored is never a warning', () => {
  assert.equal(shouldWarn(video, null), false)
  assert.equal(shouldWarn(video, 'Scene Thing'), false)
})

test('a scene warns the first time and stays quiet afterwards', () => {
  assert.equal(shouldWarn(scene, null), true)
  assert.equal(shouldWarn(scene, 'Scene Thing'), false)
})

test('the memory is per wallpaper, so a different scene is news again', () => {
  assert.equal(shouldWarn({ ...scene, title: 'Other Scene' }, 'Scene Thing'), true)
})

test('a probe with no reason to show says nothing', () => {
  assert.equal(shouldWarn({ running: true, path: null, title: 'Scene Thing' }, null), false)
})

test('the warning is remembered by wallpaper, falling back to kind', () => {
  assert.equal(warnedId(scene), 'Scene Thing')
  assert.equal(warnedId({ running: true, path: null, kind: 'project' }), 'project')
  assert.equal(warnedId({ running: true, path: null }), 'unsupported')
})
