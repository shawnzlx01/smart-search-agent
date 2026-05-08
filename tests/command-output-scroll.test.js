import { expect, test } from 'bun:test'
import {
  isNearScrollBottom,
  rememberCommandOutputScroll,
  rememberCommandPanelOpen,
  rememberNarrationDockCollapsed,
  resolveNarrationDockState,
  resolveCommandPanelState,
} from '../public/assets/command-output-scroll.js'

test('command output panel auto-opens the latest running command by default', () => {
  expect(resolveCommandPanelState({ status: 'running' }, { isLatest: true })).toEqual({
    open: true,
    followOutput: true,
    userControlledOpen: false,
  })

  expect(resolveCommandPanelState({ status: 'running' }, { isLatest: false })).toEqual({
    open: false,
    followOutput: true,
    userControlledOpen: false,
  })
})

test('command output panel keeps user open and scroll choices across renders', () => {
  const closedByUser = rememberCommandPanelOpen(
    {
      open: true,
      followOutput: true,
      userControlledOpen: false,
    },
    false
  )

  expect(
    resolveCommandPanelState(
      { status: 'running' },
      {
        isLatest: true,
        previous: closedByUser,
      }
    )
  ).toEqual({
    open: false,
    followOutput: true,
    userControlledOpen: true,
  })
})

test('command output follow mode pauses when the user scrolls away from the bottom', () => {
  expect(
    isNearScrollBottom({
      scrollHeight: 1000,
      scrollTop: 780,
      clientHeight: 200,
    })
  ).toBe(false)

  expect(
    isNearScrollBottom({
      scrollHeight: 1000,
      scrollTop: 792,
      clientHeight: 200,
    })
  ).toBe(true)

  expect(
    rememberCommandOutputScroll(
      {
        open: true,
        followOutput: true,
        userControlledOpen: false,
      },
      {
        scrollHeight: 1000,
        scrollTop: 700,
        clientHeight: 200,
      }
    )
  ).toEqual({
    open: true,
    followOutput: false,
    userControlledOpen: false,
  })
})

test('narration dock defaults to expanded and preserves user collapse choice', () => {
  expect(resolveNarrationDockState()).toEqual({
    collapsed: false,
  })

  const collapsedByUser = rememberNarrationDockCollapsed({ collapsed: false }, true)

  expect(resolveNarrationDockState(collapsedByUser)).toEqual({
    collapsed: true,
  })
  expect(rememberNarrationDockCollapsed(collapsedByUser, false)).toEqual({
    collapsed: false,
  })
})
