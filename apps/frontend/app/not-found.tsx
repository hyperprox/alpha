// A wrong or removed address: a plain sentence inside the app's frame, with a way back.
import { PageError } from '@/components/layout/PageError'

export default function NotFound() {
  return <PageError notFound text="That page does not exist. It may have been moved or removed. Go back to the dashboard, or use the menu on the left." />
}
