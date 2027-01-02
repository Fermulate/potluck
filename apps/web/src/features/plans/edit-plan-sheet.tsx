import { plansKeys, savingsKeys, updatePlanDetails, type PlanEventWithGroup } from '@potluck/api'
import { eventDetailsSchema } from '@potluck/core'
import { t } from '@potluck/i18n'
import { Button, Field, Input, Sheet, SheetContent, TextArea, toast } from '@potluck/ui'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { useDiscardGuard } from '@/features/shell/use-discard-guard'
import { supabase } from '@/lib/supabase'
import { planErrorMessage } from './format'

const FIELDS = ['title', 'location', 'description'] as const
type Details = Record<(typeof FIELDS)[number], string>

const detailsOf = (event: PlanEventWithGroup): Details => ({
  title: event.title,
  location: event.location ?? '',
  description: event.description ?? '',
})

/** Changes what a plan is called, where it is and its details, never its days or hours. */
export function EditPlanSheet({
  event,
  open,
  onOpenChange,
}: {
  event: PlanEventWithGroup
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const formId = useId()
  const queryClient = useQueryClient()
  // What was typed since the sheet opened; a field left alone shows the plan as it is now.
  const [typed, setTyped] = useState<Partial<Details>>({})
  const saved = detailsOf(event)
  const draft = { ...saved, ...typed }
  const close = () => {
    setTyped({})
    onOpenChange(false)
  }
  const guard = useDiscardGuard({
    dirty: open && FIELDS.some((field) => draft[field].trim() !== saved[field].trim()),
    title: t('expenses.form.discardChangesTitle'),
    onClose: close,
    inSheet: true,
  })
  const save = useMutation({
    mutationFn: (details: Parameters<typeof updatePlanDetails>[2]) =>
      updatePlanDetails(supabase, event.id, details),
    onSuccess: (row) => {
      queryClient.setQueryData<PlanEventWithGroup>(plansKeys.event(event.id), (prev) =>
        prev ? { ...prev, ...row } : prev,
      )
      for (const queryKey of [
        plansKeys.timelineAll(),
        plansKeys.past(),
        plansKeys.groupEvents(event.group_id),
        // A goal made for a plan goes by the plan's name.
        savingsKeys.group(event.group_id),
      ]) {
        void queryClient.invalidateQueries({ queryKey })
      }
      toast.success(t('events.edit.saved'))
      close()
    },
  })
  return (
    <Sheet open={open} onOpenChange={(next) => (next ? onOpenChange(true) : guard.close())}>
      <SheetContent
        title={t('events.edit.title')}
        closeLabel={t('common.close')}
        footer={
          <Button type="submit" form={formId} size="lg" block loading={save.isPending}>
            {t('common.save')}
          </Button>
        }
      >
        {open && (
          <DetailsForm
            id={formId}
            draft={draft}
            onChange={(patch) => setTyped((before) => ({ ...before, ...patch }))}
            error={save.isError ? planErrorMessage(save.error) : null}
            onSave={save.mutate}
          />
        )}
      </SheetContent>
      {guard.dialog}
    </Sheet>
  )
}

function DetailsForm({
  id,
  draft,
  onChange,
  error,
  onSave,
}: {
  id: string
  draft: Details
  onChange: (patch: Partial<Details>) => void
  error: string | null
  onSave: (details: { title: string; description: string | null; location: string | null }) => void
}) {
  const { title, location, description } = draft
  const [titleError, setTitleError] = useState<string>()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const parsed = eventDetailsSchema.safeParse(draft)
    // The fields stop typing at their limits, so only an empty title is left to refuse.
    if (!parsed.success) {
      setTitleError(t('errors.validation.required'))
      return
    }
    onSave(parsed.data)
  }
  return (
    <form id={id} noValidate onSubmit={submit} className="flex flex-col gap-5 pb-2">
      <Field label={t('events.create.titleLabel')} error={titleError}>
        <Input
          value={title}
          onChange={(e) => {
            onChange({ title: e.target.value })
            setTitleError(undefined)
          }}
          maxLength={120}
        />
      </Field>
      <Field label={t('events.create.locationLabel')} hint={t('common.optional')}>
        <Input
          value={location}
          onChange={(e) => onChange({ location: e.target.value })}
          placeholder={t('events.create.locationPlaceholder')}
          maxLength={200}
        />
      </Field>
      <Field label={t('events.create.descriptionLabel')} hint={t('common.optional')}>
        <TextArea
          value={description}
          onChange={(e) => onChange({ description: e.target.value })}
          placeholder={t('events.create.descriptionPlaceholder')}
          rows={4}
          maxLength={2000}
        />
      </Field>
      <p className="text-sm text-mute">{t('events.edit.hint')}</p>
      {error && (
        <p role="alert" className="text-sm font-semibold text-tomato-ink">
          {error}
        </p>
      )}
    </form>
  )
}
