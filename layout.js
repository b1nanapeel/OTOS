import './globals.css'

export const metadata = {
  title: 'Otos Brain',
  description: 'Otos Brain Application',
}

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}

