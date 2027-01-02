import { attachmentKeys } from '@potluck/api'
import { t } from '@potluck/i18n'
import { act, fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { template } from '@/features/recurring/test-utils'
import { renderInRouter } from '../router-test-utils'
import { GROUP_ID, ME, expense, seededClient } from '../test-utils'
import { ExpenseForm } from './expense-form'

vi.mock('@/lib/supabase', () => import('../fake-supabase'))
vi.mock('@/lib/auth', () => ({ useUserId: () => 'aaaaaaaa-0000-4000-8000-000000000001' }))

const close = () => fireEvent.click(screen.getByRole('button', { name: t('common.close') }))
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })

function Repeating({ onClose }: { onClose: () => void }) {
  const [next, setNext] = useState('2099-12-01')
  return (
    <ExpenseForm
      mode="recurring"
      template={template({ next_run_on: next })}
      actions={
        <button type="button" onClick={() => setNext('2100-01-01')}>
          Skip
        </button>
      }
      onDone={() => {}}
      onClose={onClose}
    />
  )
}

describe('leaving the expense form', () => {
  const openNew = async () => {
    const onClose = vi.fn()
    renderInRouter(
      <ExpenseForm mode="create" groupId={GROUP_ID} onDone={() => {}} onClose={onClose} />,
    )
    return { onClose, amount: await screen.findByRole('textbox', { name: 'Amount' }) }
  }
  const asked = () => screen.findByRole('dialog', { name: t('expenses.form.discardTitle') })

  it('asks about an amount that cannot be read yet, until it is gone', async () => {
    const { onClose, amount } = await openNew()
    type(amount, '1.234')
    close()
    expect(await asked()).toBeVisible()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: t('common.keepEditing') }))
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    type(amount, '')
    close()
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it.each(['1.234', '5'])('asks about a tax of %s on a bill by item', async (tax) => {
    const { onClose } = await openNew()
    fireEvent.click(screen.getByRole('radio', { name: t('splitTypes.itemized.short') }))
    type(screen.getByRole('textbox', { name: t('expenses.itemized.tax') }), tax)
    close()
    expect(await asked()).toBeVisible()
    expect(onClose).not.toHaveBeenCalled()
  })

  describe('with a stored receipt', () => {
    beforeEach(() => {
      URL.createObjectURL = vi.fn(() => 'blob:photo')
      URL.revokeObjectURL = vi.fn()
    })
    const saved = expense({})
    const openSaved = async () => {
      const onClose = vi.fn()
      renderInRouter(
        <ExpenseForm mode="edit" expense={saved} onDone={() => {}} onClose={onClose} />,
        seededClient((c) =>
          c.setQueryData(attachmentKeys.list(saved.id), [
            {
              expense_id: saved.id,
              position: 0,
              path: `${GROUP_ID}/stored.jpg`,
              content_type: 'image/jpeg',
              uploaded_by: ME,
              created_at: '2026-11-01T00:00:00Z',
            },
          ]),
        ),
      )
      const remove = (number: number) =>
        fireEvent.click(
          screen.getByRole('button', {
            name: t('expenses.attachments.remove', {
              name: t('expenses.attachments.photo', { number }),
            }),
          }),
        )
      await screen.findByRole('textbox', { name: 'Amount' })
      return { onClose, remove }
    }

    it('asks when it was taken off', async () => {
      const { onClose, remove } = await openSaved()
      remove(1)
      close()
      expect(
        await screen.findByRole('dialog', { name: t('expenses.form.discardChangesTitle') }),
      ).toBeVisible()
      expect(onClose).not.toHaveBeenCalled()
    })

    it('does not ask when a photo was added and taken off again', async () => {
      const { onClose, remove } = await openSaved()
      const input = screen.getByLabelText(t('expenses.attachments.label'), { selector: 'input' })
      await act(async () => {
        fireEvent.change(input, {
          target: { files: [new File(['jpg'], 'b.jpg', { type: 'image/jpeg' })] },
        })
      })
      remove(2)
      close()
      await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    })
  })

  it('does not ask after a skip, which is saved, but does after a new date', async () => {
    const onClose = vi.fn()
    renderInRouter(<Repeating onClose={onClose} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Skip' }))
    const date = screen.getByLabelText(t('expenses.recurring.nextLabel'))
    expect(date).toHaveValue('2100-01-01')
    close()
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))

    type(date, '2100-01-05')
    close()
    expect(
      await screen.findByRole('dialog', { name: t('expenses.form.discardChangesTitle') }),
    ).toBeVisible()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
