            message = e.message.replace(value, "***") if hide_input else e.message
            echo(_("Error: {message}").format(message=message), err=err)
