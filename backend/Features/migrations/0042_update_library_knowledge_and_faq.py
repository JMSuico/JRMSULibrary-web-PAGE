from django.db import migrations


def update_library_knowledge_and_faq(apps, schema_editor):
    AIFaqCache = apps.get_model("Features", "AIFaqCache")

    updates = {
        "what are the library hours": [
            "The JRMSU Katipunan Campus Library is open Monday to Friday, 7:00 AM to 7:00 PM (Philippine Time), and is closed on weekends and regular holidays."
        ],
        "what is the penalty for late returns": [
            "Overdue books incur a fine of PHP 10 per hour, paid at the Cashier with an Official Receipt (OR)."
        ],
        "how can i borrow a book": [
            "Present your validated OSAS ID and Registrar EDP at the Circulation Desk along with the book you want to borrow so staff can verify and record the loan in the system."
        ],
        "do i need a library card": [
            "Your validated JRMSU ID serves as your official library ID. For library log-in and log-out on the 1st Floor, users manually input their username and password."
        ],
        "what is the automated borrow and return process": [
            "For borrowing and returning at the Circulation Desk, staff verify your validated ID/EDP and record the book transaction digitally in the Integrated Library System (ILS); student visit log-in/log-out on the 1st Floor uses manual username and password entry."
        ],
        "is there free wifi in the library": [
            "Yes. Students, guests, and visitors can connect to free Wi-Fi in the library—there are 2 free Wi-Fi networks available. Ask the library staff for access details."
        ],
        "do you have a printer": [
            "Yes. Students can print using the library printer under Printing Service, and the printing fee depends on the library staff."
        ],
        "can i use the library computers": [
            "Yes. Students, guests, and visitors can request to use computers at the Computer Workstations inside the library (E-Library accounts use manual username and password login; gaming is prohibited)."
        ],
        "what is an automated library system": [
            "The library uses its existing in-house log-in/log-out system (with manual username and password input) and ILS for circulation, while this separate web portal provides the Rizal AI assistant and exclusive JRMSU Katipunan Campus books, E-Resources, and research references."
        ],
        "time in time out in the library": [
            "Our library is open Monday to Friday, 7:00 AM to 7:00 PM (Philippine Time). For time-in and time-out, the library uses its existing 1st Floor Log-In/Log-Out system with manual username and password input only. That physical attendance system is separate from this web portal, which showcases JRMSU Katipunan Campus exclusive books, references, and the Rizal AI assistant."
        ],
    }

    for question, answers in updates.items():
        AIFaqCache.objects.update_or_create(
            question=question,
            defaults={"answers": answers},
        )

    try:
        from django.core.cache import cache

        cache.delete("rizal_institution_context")
        cache.delete("rizal_faq_dataset")
    except Exception:
        pass


def reverse_noop(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ("Features", "0041_personnel_updated_at"),
    ]

    operations = [
        migrations.RunPython(update_library_knowledge_and_faq, reverse_noop),
    ]
