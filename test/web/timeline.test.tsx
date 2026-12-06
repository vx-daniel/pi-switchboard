import { failurePoints } from '@proxy/admin/web/pages/timeline'
import { describe, expect, test } from 'vite-plus/test'

describe('the traffic chart', () => {
  // Catches a failure dot drawn on a bucket without failures, missing on one whose only failures
  // were rejections, or placed where the requests line has no value.
  test('marks each bucket with a failure, on the requests line', () => {
    const times = [100, 200, 300, 400]
    const requests = [5, 7, null, 2]
    const failedOrRejected = [0, 3, 4, 1]

    expect(failurePoints([times, requests, failedOrRejected])).toEqual([
      [200, 7],
      [400, 2]
    ])
  })

  // Catches a chart without its failure series drawing dots from nothing, or throwing.
  test('draws no dots without the failure series', () => {
    expect(
      failurePoints([
        [100, 200],
        [1, 2]
      ])
    ).toEqual([])
  })
})
