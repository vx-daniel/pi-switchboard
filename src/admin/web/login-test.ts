/**
 * The Test button's write on the Accounts page (#431): an editor tests one login with one 1-token
 * completion. The answer is the login's result; the Accounts page reads the logins again, so the
 * card shows it and when it ran.
 *
 * @packageDocumentation
 */

import { ApiError, type LoginTest, LoginTestSchema, sendApi } from '@proxy/admin/web/api'
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query'

/**
 * Tests one login, and reads the logins again.
 *
 * @returns the mutation; its variable is the login's name
 */
export function useLoginTest(): UseMutationResult<LoginTest, Error, string> {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (login: string) =>
      sendApi(
        { method: 'POST', path: `/logins/${encodeURIComponent(login)}/test` },
        LoginTestSchema
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['accounts'] })
    }
  })
}

/**
 * Says why the last test of a login was refused (too soon, or no model to test with).
 *
 * @param mutation - the test mutation
 * @param login - the login
 * @returns the message, or `undefined` when the last test of it was not refused
 */
export function testRefusalFor(
  mutation: UseMutationResult<LoginTest, Error, string>,
  login: string
): string | undefined {
  const { error, variables } = mutation
  if (!(error instanceof ApiError) || variables !== login) return undefined
  return error.message
}
