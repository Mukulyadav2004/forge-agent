            message = e.message.replace(repr(value), "'***'") if hide_input else e.message
            echo(_("Error: {message}").format(message=message), err=err)
