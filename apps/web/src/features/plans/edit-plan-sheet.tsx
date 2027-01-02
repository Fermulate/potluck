import { plansKeys, savingsKeys, updatePlanDetails, type PlanEventWithGroup } from '@potluck/api'
import { eventDetailsSchema } from '@potluck/core'
import { t } from '@potluck/i18n'
import { Button, Field, Input, Sheet, SheetContent, TextArea, toast } from '@potluck/ui'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { supabase } from '@/lib/supabase'
import { planErrorMessage } from './format'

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
      onOpenChange(false)
    },
  })
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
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
            event={event}
            error={save.isError ? planErrorMessage(save.error) : null}
            onSave={save.mutate}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

/** Mounted with the sheet, so it always starts from the plan as it is now. */
function DetailsForm({
  id,
  event,
  error,
  onSave,
}: {
  id: string
  event: PlanEventWithGroup
  error: string | null
  onSave: (details: { title: string; description: string | null; location: string | null }) => void
}) {
  const [title, setTitle] = useState(event.title)
  const [location, setLocation] = useState(event.location ?? '')
  const [description, setDescription] = useState(event.description ?? '')
  const [titleError, setTitleError] = useState<string>()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const parsed = eventDetailsSchema.safeParse({ title, location, description })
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
            setTitle(e.target.value)
            setTitleError(undefined)
          }}
          maxLength={120}
        />
      </Field>
      <Field label={t('events.create.locationLabel')} hint={t('common.optional')}>
        <Input
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          placeholder={t('events.create.locationPlaceholder')}
          maxLength={200}
        />
      </Field>
      <Field label={t('events.create.descriptionLabel')} hint={t('common.optional')}>
        <TextArea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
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
