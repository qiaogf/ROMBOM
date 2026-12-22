import Link from "next/link";

export default function NotFound() {
  return (
    <div className="min-h-[60vh] flex flex-col items-center justify-center text-center px-4 gap-6">
      <Link href="/" className="font-logo text-4xl tracking-wider text-green-800 whitespace-nowrap">
        MROBOM-TECH
      </Link>
      <p className="text-gray-500 text-lg">Sorry, the requested page was not found.</p>
      <Link
        href="/"
        className="inline-flex items-center px-5 py-2.5 text-sm font-medium text-white bg-green-700 rounded-md hover:bg-green-800 active:bg-green-900"
      >
        Back to Homepage
      </Link>
    </div>
  );
}
